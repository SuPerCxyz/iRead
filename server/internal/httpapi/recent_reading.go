package httpapi

import (
	"errors"
	"net/http"
	"time"

	"iread/server/internal/store"
)

type recentReadingDTO struct {
	Book             bookDTO `json:"book"`
	LastClosedAt     *string `json:"lastClosedAt"`
	LatestActivityAt string  `json:"latestActivityAt"`
}

func (h *LibraryHandlers) handleRecentReading(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		return
	}
	books, err := h.store.RecentReadingBooks(r.Context())
	if err != nil {
		h.internalError(w, r, "查询最近阅读失败", err)
		return
	}
	items := make([]recentReadingDTO, 0, len(books))
	for _, book := range books {
		dto := recentReadingDTO{
			Book:             bookDTOFrom(book.BookSummary, book.Subtitle, book.ExtractionStatus),
			LatestActivityAt: book.LatestActivityAt.Format(time.RFC3339Nano),
		}
		dto.Book.Progress = progressDTOFromSummary(book.BookSummary)
		if book.LastClosedAt != nil {
			closedAt := book.LastClosedAt.Format(time.RFC3339Nano)
			dto.LastClosedAt = &closedAt
		}
		items = append(items, dto)
	}
	writeLibraryData(w, http.StatusOK, items)
}

func (h *LibraryHandlers) handleReadingClose(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut {
		w.Header().Set("Allow", "PUT")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		return
	}
	h.mutation(h.recordReadingClose).ServeHTTP(w, r)
}

func (h *LibraryHandlers) recordReadingClose(w http.ResponseWriter, r *http.Request) {
	bookID := r.PathValue("bookId")
	if !validReaderID(bookID) {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书籍不存在", nil)
		return
	}
	var input struct {
		ClosedAt string `json:"closedAt"`
	}
	if !readToolJSON(w, r, &input) {
		return
	}
	closedAt, err := time.Parse(time.RFC3339Nano, input.ClosedAt)
	if err != nil || closedAt.Before(time.Unix(0, 0)) || closedAt.After(h.now().Add(5*time.Minute)) {
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "关闭时间无效", map[string]string{"field": "closedAt"})
		return
	}
	if err := h.store.RecordReadingClose(r.Context(), bookID, closedAt); err != nil {
		if errors.Is(err, store.ErrBookNotFound) {
			writeLibraryError(w, r, http.StatusNotFound, "not_found", "书籍不存在", map[string]string{"reason": "book_missing"})
			return
		}
		h.internalError(w, r, "保存最近关闭失败", err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}
