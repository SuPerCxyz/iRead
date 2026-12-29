package httpapi

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"iread/server/internal/metadata"
	"iread/server/internal/store"
)

func (h *LibraryHandlers) requireDetailsBook(w http.ResponseWriter, r *http.Request, bookID string) bool {
	found, err := h.store.BookExists(r.Context(), bookID)
	if err != nil {
		h.internalError(w, r, "校验详情图书失败", err)
		return false
	}
	if !found {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书籍不存在", nil)
	}
	return found
}

func (h *LibraryHandlers) patchBookReview(w http.ResponseWriter, r *http.Request, bookID string) {
	fields, ok := decodeMetadataBodyWith[manualMetadataRequest](w, r, json.Unmarshal)
	if !ok {
		return
	}
	invalidate := func(field, message string) {
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request", message, map[string]string{"field": field})
	}
	if len(fields) == 0 {
		invalidate("body", "请提供评分或书评")
		return
	}
	var patch store.PersonalBookReviewPatch
	for field, value := range fields {
		switch field {
		case "rating":
			patch.RatingSupplied = true
			if err := json.Unmarshal(value, &patch.Rating); err != nil ||
				patch.Rating != nil && (*patch.Rating < 1 || *patch.Rating > 5) {
				invalidate(field, "评分必须为 1 到 5 的整数，清空时请使用 null")
				return
			}
		case "review":
			patch.ReviewSupplied = true
			if err := json.Unmarshal(value, &patch.Review); err != nil {
				invalidate(field, "书评必须为文本")
				return
			}
			if patch.Review != nil {
				text, ok := metadata.NormalizeBookText(*patch.Review)
				if !ok {
					invalidate(field, "书评需要 1 到 10000 个有效字符，清空时请使用 null")
					return
				}
				patch.Review = &text
			}
		default:
			invalidate(field, "请求包含未知评价字段")
			return
		}
	}
	review, err := h.store.PatchPersonalBookReview(r.Context(), bookID, patch)
	if errors.Is(err, store.ErrBookNotFound) {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书籍不存在", nil)
		return
	}
	if err != nil {
		h.internalError(w, r, "保存书籍个人评价失败", err)
		return
	}
	writeLibraryData(w, http.StatusOK, review)
}

func readingLogFilter(values url.Values) (store.LogOptions, string, error) {
	var f store.LogOptions
	tz := values.Get("tz")
	if tz == "" {
		tz = defaultReadingTimezone
	}
	f.Order = values.Get("sort")
	if f.Order == "" {
		f.Order = "newest"
	}
	if (f.Order != "newest" && f.Order != "oldest" && f.Order != "duration") || tz == "Local" || len(tz) > 100 {
		return f, "", store.ErrReaderInvalidInput
	}
	var err error
	if f.Timezone, err = time.LoadLocation(tz); err != nil {
		return f, "", err
	}
	from, to := values.Get("from"), values.Get("to")
	parse := func(raw string) (time.Time, error) {
		day, e := time.ParseInLocation(time.DateOnly, raw, f.Timezone)
		if e != nil || day.Year() < 2 || day.Year() >= 9999 {
			return day, store.ErrReaderInvalidInput
		}
		return day, nil
	}
	if from != "" {
		if f.Start, err = parse(from); err != nil {
			return f, "", err
		}
	}
	if to != "" {
		day, err := parse(to)
		if err != nil || day.Before(f.Start) {
			return f, "", store.ErrReaderInvalidInput
		}
		f.End = day.AddDate(0, 0, 1)
	}
	if from == "" && to == "" && tz == defaultReadingTimezone && f.Order == "newest" {
		return f, "", nil
	}
	key := sha256.Sum256([]byte(from + "|" + to + "|" + tz + "|" + f.Order))
	return f, hex.EncodeToString(key[:]), nil
}

type readingLogCursor struct {
	Filter    string `json:"filter,omitempty"`
	Duration  int64  `json:"duration,omitempty"`
	BookID    string `json:"bookId"`
	EndedAt   string `json:"endedAt"`
	SessionID string `json:"sessionId"`
}

func (h *LibraryHandlers) getBookReadingLog(w http.ResponseWriter, r *http.Request, bookID string) {
	values := r.URL.Query()
	filter, scope, err := readingLogFilter(values)
	if err != nil {
		writeLibraryError(w, r, 400, "invalid_request", "日期范围、时区或排序无效", nil)
		return
	}
	limit := 20
	if raw := values.Get("limit"); raw != "" {
		next, err := strconv.Atoi(raw)
		if err != nil || next < 1 || next > 100 {
			writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "分页数量须在 1 到 100 之间", nil)
			return
		}
		limit = next
	}
	var after *store.ReadingLogCursor
	if cursor := values.Get("cursor"); cursor != "" {
		raw, err := base64.RawURLEncoding.DecodeString(cursor)
		var token readingLogCursor
		if err != nil || len(cursor) > 512 || json.Unmarshal(raw, &token) != nil || token.BookID != bookID || token.Filter != scope || token.Duration < 0 || token.Duration > store.MaxReadingSessionSeconds {
			writeLibraryError(w, r, http.StatusBadRequest, "invalid_cursor", "阅读日志游标无效", nil)
			return
		}
		endedAt, err := time.Parse(time.RFC3339Nano, token.EndedAt)
		decoded, idErr := hex.DecodeString(token.SessionID)
		if err != nil || idErr != nil || len(decoded) != 16 {
			writeLibraryError(w, r, http.StatusBadRequest, "invalid_cursor", "阅读日志游标无效", nil)
			return
		}
		after = &store.ReadingLogCursor{EndedAt: endedAt, SessionID: token.SessionID, Duration: token.Duration}
	}
	result, err := h.store.ListBookReadingLog(r.Context(), bookID, filter, after, limit+1)
	sessions := result.Sessions
	if err != nil {
		h.internalError(w, r, "读取书籍阅读日志失败", err)
		return
	}
	var nextCursor *string
	if len(sessions) > limit {
		tail := sessions[limit-1]
		token, _ := json.Marshal(readingLogCursor{BookID: bookID, Filter: scope, Duration: tail.DurationSeconds, EndedAt: tail.EndedAt.Format(time.RFC3339Nano), SessionID: tail.SessionID})
		cursor := base64.RawURLEncoding.EncodeToString(token)
		nextCursor = &cursor
		sessions = sessions[:limit]
	}
	items := make([]readingSessionDTO, 0, len(sessions))
	for _, session := range sessions {
		items = append(items, readingSessionDTOFrom(session))
	}
	response := map[string]any{"items": items, "nextCursor": nextCursor}
	if after == nil {
		response["summary"] = result.Summary
		response["trend"] = result.Trend
	}
	writeLibraryData(w, http.StatusOK, response)

}

func (h *LibraryHandlers) getRelatedBooks(w http.ResponseWriter, r *http.Request, bookID string) {
	books, err := h.store.ListRelatedBooks(r.Context(), bookID)
	if err != nil {
		h.internalError(w, r, "读取本地相关图书失败", err)
		return
	}
	type related struct {
		BookID  string        `json:"bookId"`
		Title   string        `json:"title"`
		Cover   *bookCoverDTO `json:"cover"`
		Reasons []string      `json:"reasons"`
	}
	items := make([]related, 0, len(books))
	for _, book := range books {
		items = append(items, related{BookID: book.BookID, Title: book.Title,
			Cover: coverFor(book.BookID, book.IndexVersion, book.CoverResourceID), Reasons: book.Reasons})
	}
	writeLibraryData(w, http.StatusOK, items)
}
