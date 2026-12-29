package httpapi

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"

	"iread/server/internal/library"
	librarysettings "iread/server/internal/library/settings"
	appsettings "iread/server/internal/settings"
	"iread/server/internal/store"
)

type bookListMeta struct {
	NextCursor *string `json:"nextCursor"`
	Total      *int64  `json:"total"`
}

type bookCursorPayload struct {
	Trash        bool   `json:"trash,omitempty"`
	Tag          string `json:"tag,omitempty"`
	Version      int    `json:"v"`
	Sort         string `json:"sort"`
	Query        string `json:"q,omitempty"`
	Format       string `json:"format,omitempty"`
	ReadingState string `json:"readingState,omitempty"`
	Collection   string `json:"collection,omitempty"`
	Scope        string `json:"scope,omitempty"`
	Series       string `json:"series,omitempty"`
	Favorites    bool   `json:"favorites,omitempty"`
	Key          string `json:"key"`
	ID           string `json:"id"`
	HasProgress  bool   `json:"hasProgress,omitempty"`
}

func encodeBookCursor(payload bookCursorPayload) string {
	raw, err := json.Marshal(payload)
	if err != nil {
		return ""
	}
	return base64.RawURLEncoding.EncodeToString(raw)
}

func decodeBookCursor(value string) (bookCursorPayload, bool) {
	raw, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil {
		return bookCursorPayload{}, false
	}
	var payload bookCursorPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		return bookCursorPayload{}, false
	}
	if payload.Version != 1 || payload.ID == "" {
		return bookCursorPayload{}, false
	}
	return payload, true
}

func (h *LibraryHandlers) handleBookCollection(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		return
	}
	h.listBooks(w, r)
}

func (h *LibraryHandlers) listBooks(w http.ResponseWriter, r *http.Request) {
	values := r.URL.Query()
	allowed := map[string]bool{
		"q": true, "format": true, "sort": true, "readingState": true,
		"cursor": true, "limit": true,
		"trash": true, "tag": true, "collection": true, "scope": true, "series": true, "favorites": true,
	}
	for key := range values {
		if !allowed[key] {
			writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "不支持的查询参数", map[string]any{"field": key})
			return
		}
	}
	readingState := strings.ToLower(strings.TrimSpace(values.Get("readingState")))
	if readingState != "" && !store.ReadingStateValid(readingState) {
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request",
			"readingState 仅支持 unread/reading/finished", map[string]any{"field": "readingState"})
		return
	}
	collectionID := strings.TrimSpace(values.Get("collection"))
	if collectionID != "" && !validReaderID(collectionID) {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书架不存在", nil)
		return
	}
	scope := strings.ToLower(strings.TrimSpace(values.Get("scope")))
	if scope != "" && !store.BuiltinScopeValid(scope) {
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request",
			"scope 不受支持", map[string]any{"field": "scope"})
		return
	}
	trash := values.Get("trash") == "true"
	if values.Has("trash") && !trash && values.Get("trash") != "false" {
		writeLibraryError(w, r, 400, "invalid_request", "回收站筛选参数无效", nil)
		return
	}
	tag := strings.TrimSpace(values.Get("tag"))
	if values.Has("tag") && !validTag(tag) {
		writeLibraryError(w, r, 400, "invalid_request", "标签无效", nil)
		return
	}
	series := strings.TrimSpace(values.Get("series"))
	if values.Has("series") && !isValidSeriesName(series) {
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request",
			"series 必须为 1 到 200 个字符", map[string]any{"field": "series"})
		return
	}
	var favoritesOnly bool
	if values.Has("favorites") {
		switch values.Get("favorites") {
		case "true":
			favoritesOnly = true
		case "false":
		default:
			writeLibraryError(w, r, http.StatusBadRequest, "invalid_request",
				"favorites 仅支持 true 或 false", map[string]any{"field": "favorites"})
			return
		}
	}

	limit := defaultBookListLimit
	if values.Has("limit") {
		raw := values.Get("limit")
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed <= 0 || parsed > maxBookListLimit {
			writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "limit 必须在 1 到 100 之间",
				map[string]any{"field": "limit"})
			return
		}
		limit = parsed
	}

	query := strings.TrimSpace(values.Get("q"))
	format := strings.ToLower(strings.TrimSpace(values.Get("format")))
	sortOrder := strings.TrimSpace(values.Get("sort"))
	if sortOrder == "" {
		sortOrder = "recent-added"
	}
	switch sortOrder {
	case "recent-added", "recent-read", "title", "updated":
	default:
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "sort 不受支持",
			map[string]any{"field": "sort"})
		return
	}

	var cursor *library.BookCursor
	if values.Has("cursor") && values.Get("cursor") != "" {
		payload, ok := decodeBookCursor(values.Get("cursor"))
		if !ok {
			writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "cursor 无效", map[string]any{"field": "cursor"})
			return
		}
		if payload.Sort != sortOrder || payload.Query != query || payload.Format != format ||
			payload.ReadingState != readingState || payload.Collection != collectionID ||
			payload.Trash != trash || payload.Tag != tag || payload.Scope != scope || payload.Series != series || payload.Favorites != favoritesOnly {
			writeLibraryError(w, r, http.StatusBadRequest, "invalid_request",
				"cursor 与当前筛选/排序不匹配", map[string]any{"field": "cursor"})
			return
		}
		cursor = &library.BookCursor{Key: payload.Key, ID: payload.ID, HasProgress: payload.HasProgress}
	}

	page, apiErr := h.service.ListBooks(r.Context(), library.BookListParams{
		Trash:         trash,
		Query:         query,
		Format:        format,
		ReadingState:  readingState,
		CollectionID:  collectionID,
		Scope:         scope,
		Series:        series,
		Tag:           tag,
		FavoritesOnly: favoritesOnly,
		Sort:          sortOrder,
		Cursor:        cursor,
		Limit:         limit,
	})
	if apiErr != nil {
		h.writeServiceError(w, r, apiErr)
		return
	}
	books := make([]bookDTO, 0, len(page.Books))
	for _, item := range page.Books {
		dto := bookDTOFrom(item.BookSummary, item.Subtitle, item.ExtractionStatus)
		dto.Progress = progressDTOFromSummary(item.BookSummary)
		books = append(books, dto)
	}
	var nextCursor *string
	if page.NextCursor != nil {
		encoded := encodeBookCursor(bookCursorPayload{
			Trash:        trash,
			Version:      1,
			Sort:         sortOrder,
			Query:        query,
			Format:       format,
			ReadingState: readingState,
			Collection:   collectionID,
			Scope:        scope,
			Series:       series,
			Tag:          tag,
			Favorites:    favoritesOnly,
			Key:          page.NextCursor.Key,
			ID:           page.NextCursor.ID,
			HasProgress:  page.NextCursor.HasProgress,
		})
		if encoded != "" {
			nextCursor = &encoded
		}
	}
	total := page.Total
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, struct {
		Data []bookDTO    `json:"data"`
		Meta bookListMeta `json:"meta"`
	}{
		Data: books,
		Meta: bookListMeta{NextCursor: nextCursor, Total: &total},
	})
}

func (h *LibraryHandlers) handleBookItem(w http.ResponseWriter, r *http.Request) {
	suffix := strings.TrimPrefix(r.URL.Path, "/api/v1/books/")
	parts := strings.Split(suffix, "/")
	if len(parts) == 0 || parts[0] == "" {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书籍不存在", nil)
		return
	}
	bookID := parts[0]
	switch {
	case len(parts) == 1:
		switch r.Method {
		case http.MethodGet:
			h.getBook(w, r, bookID)
		case http.MethodPatch:
			h.mutation(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				h.renameBook(w, r, bookID)
			})).ServeHTTP(w, r)
		default:
			w.Header().Set("Allow", "GET, PATCH")
			writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		}
	case len(parts) == 2 && parts[1] == "download":
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
			return
		}
		h.downloadBook(w, r, bookID)
	case len(parts) == 2 && parts[1] == "document-position":
		h.mutation(func(w http.ResponseWriter, r *http.Request) { h.setDocumentPosition(w, r, bookID) }).ServeHTTP(w, r)
	case len(parts) == 2 && parts[1] == "document-preview":
		h.getDocumentPreview(w, r, bookID)
	case len(parts) == 4 && parts[1] == "versions" && parts[3] == "document-preview":
		h.getDocumentContent(w, r, bookID, parts[2])
	case len(parts) == 2 && parts[1] == "cover":
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
			return
		}
		h.getCover(w, r, bookID)
	case h.store != nil && len(parts) == 2 && parts[1] == "review":
		if r.Method != http.MethodPatch {
			w.Header().Set("Allow", "PATCH")
			writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
			return
		}
		h.mutation(func(w http.ResponseWriter, r *http.Request) { h.patchBookReview(w, r, bookID) }).ServeHTTP(w, r)
	case h.store != nil && len(parts) == 2 && (parts[1] == "reading-log" || parts[1] == "related"):
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
			return
		}
		if !h.requireDetailsBook(w, r, bookID) {
			return
		}
		if parts[1] == "reading-log" {
			h.getBookReadingLog(w, r, bookID)
		} else {
			h.getRelatedBooks(w, r, bookID)
		}
	case len(parts) == 2 && parts[1] == "reindex":
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
			return
		}
		h.mutation(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h.reindexBook(w, r, bookID)
		})).ServeHTTP(w, r)
	default:
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书籍不存在", nil)
	}
}

func (h *LibraryHandlers) getBook(w http.ResponseWriter, r *http.Request, bookID string) {
	detail, apiErr := h.service.GetBookDetail(r.Context(), bookID)
	if apiErr != nil {
		h.writeServiceError(w, r, apiErr)
		return
	}
	dto := bookDetailDTOFrom(detail)
	dto.Progress = progressDTOFromSummary(detail.BookSummary)
	if h.store != nil {
		review, activity, err := h.store.GetBookDetailsActivity(r.Context(), bookID)
		if errors.Is(err, store.ErrBookNotFound) {
			writeLibraryError(w, r, http.StatusNotFound, "not_found", "书籍不存在", nil)
			return
		}
		if err != nil {
			h.internalError(w, r, "读取书籍个人评价和阅读活动失败", err)
			return
		}
		dto.Trashed, err = h.store.IsTrashed(r.Context(), bookID)
		if err != nil {
			h.internalError(w, r, "读取回收状态失败", err)
			return
		}
		state, err := h.store.ReadingReset(r.Context(), bookID, "", "", "")
		if err != nil {
			h.internalError(w, r, "读取进度重置状态失败", err)
			return
		}
		dto.ProgressCleared = state.Cleared
		dto.Editions, err = h.store.Editions(r.Context(), bookID)
		if err != nil {
			h.internalError(w, r, "读取其他版本失败", err)
			return
		}
		dto.Tags, err = h.store.BookTags(r.Context(), bookID)
		if err != nil {
			h.internalError(w, r, "读取书籍标签失败", err)
			return
		}
		dto.PersonalReview = &review
		dto.ReadingActivity = &bookReadingActivityDTO{TotalSeconds: activity.TotalSeconds}
		if activity.LastCompletion != nil {
			dto.ReadingActivity.LastCompletion = &bookCompletionEvidenceDTO{
				At: apiTime(activity.LastCompletion.At), Source: activity.LastCompletion.Source,
			}
		}
	}
	writeLibraryData(w, http.StatusOK, dto)
}

const maxBookRenameBodyBytes int64 = 64 << 10

type renameBookRequest struct {
	Title *string `json:"title"`
}

// renameBook 修改显示书名，并同步把磁盘原件重命名为“安全书名 + 原扩展名”。
func (h *LibraryHandlers) renameBook(w http.ResponseWriter, r *http.Request, bookID string) {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeLibraryError(w, r, http.StatusUnsupportedMediaType, "unsupported_media_type", "仅支持 application/json", nil)
		return
	}
	if r.ContentLength > maxBookRenameBodyBytes {
		writeLibraryError(w, r, http.StatusRequestEntityTooLarge, "payload_too_large", "请求体超过 64 KiB", nil)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxBookRenameBodyBytes+1))
	if err != nil {
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "读取请求体失败", nil)
		return
	}
	if int64(len(body)) > maxBookRenameBodyBytes {
		writeLibraryError(w, r, http.StatusRequestEntityTooLarge, "payload_too_large", "请求体超过 64 KiB", nil)
		return
	}
	var request renameBookRequest
	if err := decodeStrictJSON(body, &request); err != nil {
		writeRenameDecodeError(w, r, err)
		return
	}
	if request.Title == nil {
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request", "缺少 title",
			map[string]any{"field": "title", "reason": "required"})
		return
	}
	detail, apiErr := h.service.RenameBook(r.Context(), bookID, *request.Title)
	if apiErr != nil {
		h.writeServiceError(w, r, apiErr)
		return
	}
	dto := bookDetailDTOFrom(detail)
	dto.Progress = progressDTOFromSummary(detail.BookSummary)
	writeLibraryData(w, http.StatusOK, dto)
}

// downloadBook 流式返回当前登记的原件；文件名=显示书名+原扩展名。
func (h *LibraryHandlers) downloadBook(w http.ResponseWriter, r *http.Request, bookID string) {
	original, apiErr := h.service.OpenOriginal(r.Context(), bookID)
	if apiErr != nil {
		h.writeServiceError(w, r, apiErr)
		return
	}
	serveOriginal(w, r, original)
}

func serveOriginal(w http.ResponseWriter, r *http.Request, original *library.OriginalFile) {
	defer original.File.Close()

	w.Header().Set("Content-Type", original.MediaType)
	w.Header().Set("Content-Disposition", attachmentContentDisposition(original.Name))
	w.Header().Set("ETag", `"`+original.SHA256+`"`)
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Del("Content-Encoding")

	// HEAD 只描述完整表示，不把 Range 当分页传输；GET 仍由 ServeContent
	// 处理 Range/条件请求/304。
	serveRequest := r
	if r.Method == http.MethodHead {
		serveRequest = r.Clone(r.Context())
		serveRequest.Header.Del("Range")
	}
	http.ServeContent(w, serveRequest, original.Name, original.ModTime, original.File)
}

// attachmentContentDisposition 使用标准 MIME 参数编码；非 ASCII 文件名由
// mime.FormatMediaType 输出 RFC 2231 的 filename*。
func attachmentContentDisposition(fileName string) string {
	value := mime.FormatMediaType("attachment", map[string]string{"filename": fileName})
	if value == "" {
		return `attachment; filename="book"`
	}
	return value
}

// writeRenameDecodeError 区分 JSON 语法错误与语义校验：未知字段/类型不符
// 返回 422 并定位字段，语法错误保持 400。
func writeRenameDecodeError(w http.ResponseWriter, r *http.Request, err error) {
	var typeErr *json.UnmarshalTypeError
	if errors.As(err, &typeErr) {
		field := typeErr.Field
		if field == "" {
			field = "body"
		}
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request", "title 类型不正确",
			map[string]any{"field": field, "reason": "invalid_type"})
		return
	}
	const unknownFieldPrefix = "json: unknown field "
	if strings.HasPrefix(err.Error(), unknownFieldPrefix) {
		field := strings.Trim(strings.TrimPrefix(err.Error(), unknownFieldPrefix), `"`)
		if field == "" {
			field = "body"
		}
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request", "请求包含未知字段",
			map[string]any{"field": field, "reason": "unknown_field"})
		return
	}
	writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "请求体不是合法的 JSON", nil)
}

type reindexTaskDTO struct {
	TaskID string `json:"taskId"`
}

// reindexBook 创建新的 book.index 任务；已有活动任务时返回同一 taskId（202）。
func (h *LibraryHandlers) reindexBook(w http.ResponseWriter, r *http.Request, bookID string) {
	task, _, apiErr := h.service.ReindexBook(r.Context(), bookID)
	if apiErr != nil {
		h.writeServiceError(w, r, apiErr)
		return
	}
	writeLibraryData(w, http.StatusAccepted, reindexTaskDTO{TaskID: task.ID})
}

func (h *LibraryHandlers) getCover(w http.ResponseWriter, r *http.Request, bookID string) {
	values := r.URL.Query()
	for key := range values {
		if key != "variant" && key != "v" && key != "u" {
			writeLibraryError(w, r, http.StatusBadRequest, "invalid_request",
				"封面接口只接受 variant、v 与 u", map[string]any{"field": key})
			return
		}
	}
	variant := values.Get("variant")
	if variant != "grid" && variant != "detail" {
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request",
			"variant 仅支持 grid/detail", map[string]any{"field": "variant"})
		return
	}
	versionRaw := values.Get("v")
	version, err := strconv.ParseInt(versionRaw, 10, 64)
	if err != nil || version < 0 {
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request",
			"v 必须是非负整数", map[string]any{"field": "v"})
		return
	}
	cover, apiErr := h.service.OpenCover(r.Context(), bookID, variant, version)
	if apiErr != nil {
		h.writeServiceError(w, r, apiErr)
		return
	}
	defer cover.File.Close()
	w.Header().Set("Content-Type", cover.MediaType)
	w.Header().Set("ETag", cover.ETag)
	w.Header().Set("Cache-Control", "private, no-cache")
	http.ServeContent(w, r, cover.Name, cover.ModTime, cover.File)
}

func progressDTOFromSummary(summary store.BookSummary) *progressDTO {
	if summary.ProgressPercent == nil || summary.ProgressUpdatedAt == nil {
		return nil
	}
	return &progressDTO{
		ProgressPercent: *summary.ProgressPercent,
		UpdatedAt:       apiTime(*summary.ProgressUpdatedAt),
	}
}

const maxLibrarySettingsBodyBytes int64 = 64 << 10

type putLibrarySettingsRequest struct {
	SchemaVersion *int64          `json:"schemaVersion"`
	BaseRevision  *string         `json:"baseRevision"`
	Value         json.RawMessage `json:"value"`
}

func (h *LibraryHandlers) handleLibrarySettings(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		h.getLibrarySettings(w, r)
	case http.MethodPut:
		h.mutation(http.HandlerFunc(h.putLibrarySettings)).ServeHTTP(w, r)
	default:
		w.Header().Set("Allow", "GET, PUT")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
	}
}

func (h *LibraryHandlers) getLibrarySettings(w http.ResponseWriter, r *http.Request) {
	record, apiErr := h.service.GetLibrarySettings(r.Context())
	if apiErr != nil {
		h.writeLibrarySettingsError(w, r, apiErr)
		return
	}
	dto, err := librarysettings.RecordDTO(record)
	if err != nil {
		writeLibraryError(w, r, http.StatusInternalServerError, "internal_error", "服务器内部错误", nil)
		return
	}
	writeLibraryData(w, http.StatusOK, dto)
}

func (h *LibraryHandlers) putLibrarySettings(w http.ResponseWriter, r *http.Request) {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeLibraryError(w, r, http.StatusUnsupportedMediaType, "unsupported_media_type", "仅支持 application/json", nil)
		return
	}
	if r.ContentLength > maxLibrarySettingsBodyBytes {
		writeLibraryError(w, r, http.StatusRequestEntityTooLarge, "payload_too_large", "请求体超过 64 KiB", nil)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxLibrarySettingsBodyBytes+1))
	if err != nil {
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "读取请求体失败", nil)
		return
	}
	if int64(len(body)) > maxLibrarySettingsBodyBytes {
		writeLibraryError(w, r, http.StatusRequestEntityTooLarge, "payload_too_large", "请求体超过 64 KiB", nil)
		return
	}
	var request putLibrarySettingsRequest
	if err := decodeStrictJSON(body, &request); err != nil {
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "请求体不是合法的 JSON", nil)
		return
	}
	if request.SchemaVersion == nil {
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "缺少 schemaVersion",
			map[string]any{"field": "schemaVersion"})
		return
	}
	if *request.SchemaVersion != librarysettings.SchemaVersion {
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "schemaVersion 仅支持 1",
			map[string]any{"field": "schemaVersion"})
		return
	}
	if request.BaseRevision == nil {
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "缺少 baseRevision",
			map[string]any{"field": "baseRevision"})
		return
	}
	baseRevision, err := appsettings.ParseRevision(*request.BaseRevision)
	if err != nil {
		details := map[string]any{}
		var validation *appsettings.ValidationError
		if errors.As(err, &validation) && validation.Field != "" {
			details["field"] = validation.Field
		}
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "baseRevision 无效", details)
		return
	}
	if len(strings.TrimSpace(string(request.Value))) == 0 {
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "缺少 value",
			map[string]any{"field": "value"})
		return
	}
	if _, err := librarysettings.ParseValue(request.Value); err != nil {
		details := map[string]any{}
		message := "书库设置值无效"
		var validation *librarysettings.ValidationError
		if errors.As(err, &validation) {
			if validation.Field != "" {
				details["field"] = validation.Field
			}
			if validation.Message != "" {
				message = validation.Message
			}
		}
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request", message, details)
		return
	}

	record, apiErr := h.service.PutLibrarySettings(r.Context(), baseRevision, request.Value)
	if apiErr != nil {
		h.writeLibrarySettingsError(w, r, apiErr)
		return
	}
	dto, err := librarysettings.RecordDTO(record)
	if err != nil {
		writeLibraryError(w, r, http.StatusInternalServerError, "internal_error", "服务器内部错误", nil)
		return
	}
	writeLibraryData(w, http.StatusOK, dto)
}

func (h *LibraryHandlers) writeLibrarySettingsError(w http.ResponseWriter, r *http.Request, apiErr *library.SettingsError) {
	details := map[string]any{}
	if apiErr.Field != "" {
		details["field"] = apiErr.Field
	}
	if apiErr.Current != nil {
		if dto, err := librarysettings.RecordDTO(*apiErr.Current); err == nil {
			details["current"] = dto
		}
	}
	var payload any = details
	if len(details) == 0 {
		payload = nil
	}
	writeLibraryError(w, r, apiErr.Status, apiErr.Code, apiErr.Message, payload)
}
