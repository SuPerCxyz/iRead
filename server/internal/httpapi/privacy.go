package httpapi

import (
	"errors"
	"net/http"

	"iread/server/internal/metadataservice"
	"iread/server/internal/store"
)

func (h *LibraryHandlers) privacyActivity(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		methodNotAllowed(w, r, "GET")
		return
	}
	entries, err := h.store.ContentActivity(r.Context())
	if err != nil {
		h.internalError(w, r, "无法读取联网记录", err)
		return
	}
	writeLibraryData(w, 200, map[string]any{"items": entries})
}
func (h *LibraryHandlers) contentPrivacy(w http.ResponseWriter, r *http.Request) {
	bookID := r.PathValue("id")
	key := "offline"
	if bookID != "" {
		key = "private"
	}
	if r.Method != http.MethodGet && r.Method != http.MethodPut {
		methodNotAllowed(w, r, "GET, PUT")
		return
	}
	value, err := h.store.ContentPrivacy(r.Context(), bookID)
	if errors.Is(err, store.ErrBookNotFound) {
		writeLibraryError(w, r, 404, "not_found", "书籍不存在", nil)
		return
	}
	if err != nil {
		h.internalError(w, r, "读取隐私设置失败", err)
		return
	}
	if r.Method == http.MethodGet {
		response := map[string]any{key: value}
		if bookID != "" {
			snapshot, err := h.store.GetMetadataSnapshot(r.Context(), bookID)
			if err != nil {
				h.internalError(w, r, "读取检索字段失败", err)
				return
			}
			q := metadataservice.QueryForSnapshot(snapshot)
			response["metadataQuery"] = map[string]string{"title": q.Title, "author": q.Author, "isbn": q.ISBN}
		}
		writeLibraryData(w, 200, response)
		return
	}
	h.mutation(func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Offline *bool `json:"offline"`
			Private *bool `json:"private"`
		}
		if !readToolJSON(w, r, &input) {
			return
		}
		next, other := input.Offline, input.Private
		if bookID != "" {
			next, other = other, next
		}
		if next == nil || other != nil {
			writeLibraryError(w, r, 400, "invalid_request", "隐私设置无效", nil)
			return
		}
		if err := h.store.SetContentPrivacy(r.Context(), bookID, *next); err != nil {
			h.internalError(w, r, "保存隐私设置失败", err)
			return
		}
		writeLibraryData(w, 200, map[string]bool{key: *next})
	}).ServeHTTP(w, r)
}
