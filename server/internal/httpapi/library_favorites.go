package httpapi

import (
	"errors"
	"net/http"

	"iread/server/internal/store"
)

type bookFavoriteDTO struct {
	BookID   string `json:"bookId"`
	Favorite bool   `json:"favorite"`
}

func (h *LibraryHandlers) handleBookFavorite(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut {
		w.Header().Set("Allow", "PUT")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		return
	}
	h.mutation(h.putBookFavorite).ServeHTTP(w, r)
}

func (h *LibraryHandlers) putBookFavorite(w http.ResponseWriter, r *http.Request) {
	bookID := r.PathValue("bookId")
	if !validReaderID(bookID) {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书籍不存在", nil)
		return
	}
	body, ok := h.readShelfJSON(w, r)
	if !ok {
		return
	}
	var request struct {
		Favorite *bool `json:"favorite"`
	}
	if err := decodeStrictJSON(body, &request); err != nil {
		writeStrictDecodeError(w, r, err)
		return
	}
	if request.Favorite == nil {
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request", "缺少 favorite",
			map[string]any{"field": "favorite"})
		return
	}
	err := h.store.SetBookFavorite(r.Context(), bookID, *request.Favorite)
	if errors.Is(err, store.ErrBookNotFound) {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书籍不存在", nil)
		return
	}
	if err != nil {
		h.internalError(w, r, "更新整书收藏失败", err)
		return
	}
	writeLibraryData(w, http.StatusOK, bookFavoriteDTO{BookID: bookID, Favorite: *request.Favorite})
}
