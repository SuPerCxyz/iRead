package httpapi

import (
	"errors"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"iread/server/internal/store"
)

func validTag(tag string) bool {
	return tag != "" && utf8.ValidString(tag) && utf8.RuneCountInString(tag) <= 60 && strings.IndexFunc(tag, unicode.IsControl) < 0
}
func (h *LibraryHandlers) tags(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		methodNotAllowed(w, r, "GET")
		return
	}
	tags, err := h.store.BookTags(r.Context(), "")
	if err != nil {
		h.internalError(w, r, "无法读取标签", err)
		return
	}
	writeLibraryData(w, 200, map[string]any{"items": tags})
}
func (h *LibraryHandlers) batchBooks(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		methodNotAllowed(w, r, "POST")
		return
	}
	var input struct {
		Series *string  `json:"series"`
		IDs    []string `json:"bookIds"`
		Action string   `json:"action"`
		Tag    string   `json:"tag"`
	}
	if !readToolJSON(w, r, &input) {
		return
	}
	input.Tag = strings.TrimSpace(input.Tag)
	withTag := input.Action == "tag" || input.Action == "untag"
	if len(input.IDs) < 1 || len(input.IDs) > 1000 || withTag && !validTag(input.Tag) || !withTag && input.Tag != "" {
		writeLibraryError(w, r, 400, "invalid_request", "请选择 1–1000 本书，标签长度为 1–60 字", nil)
		return
	}
	series := ""
	if input.Series != nil {
		series = strings.TrimSpace(*input.Series)
		if !isValidSeriesName(series) {
			writeLibraryError(w, r, 400, "invalid_request", "系列名称无效", nil)
			return
		}
	}
	n, err := h.store.BatchBooksInSeries(r.Context(), input.IDs, input.Action, input.Tag, series, h.now())
	switch {
	case errors.Is(err, store.ErrSeriesConflict):
		writeLibraryError(w, r, 409, "series_conflict", "系列中的图书已变化，未修改任何记录。请刷新后重新选择。", nil)
	case errors.Is(err, store.ErrReaderInvalidInput):
		writeLibraryError(w, r, 400, "invalid_request", "批量操作无效", nil)
	case errors.Is(err, store.ErrBookNotFound):
		writeLibraryError(w, r, 404, "not_found", "存在无效书籍，未修改任何记录", nil)
	case err != nil:
		h.internalError(w, r, "批量操作失败", err)
	default:
		writeLibraryData(w, 200, map[string]int{"updated": n})
	}
}

func (h *LibraryHandlers) seriesDetail(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		methodNotAllowed(w, r, "GET")
		return
	}
	name := strings.TrimSpace(r.URL.Query().Get("name"))
	if !isValidSeriesName(name) {
		writeLibraryError(w, r, 400, "invalid_request", "系列名称无效", nil)
		return
	}
	books, err := h.store.SeriesDetail(r.Context(), name)
	if err != nil {
		h.internalError(w, r, "读取系列失败", err)
		return
	}
	type volume struct {
		CanRead    bool `json:"canRead"`
		CanPreview bool `json:"canPreview"`
		store.SeriesVolume
		CoverHref string `json:"coverHref,omitempty"`
	}
	items := make([]volume, 0, len(books))
	for _, book := range books {
		cap := readingCapabilitiesFor(book.Format, book.Status, book.ExtractionStatus)
		v := volume{SeriesVolume: book, CanRead: cap.CanRead, CanPreview: cap.CanPreview}
		if cover := coverFor(book.BookID, book.IndexVersion, book.CoverResourceID); cover != nil {
			v.CoverHref = cover.Href
		}
		items = append(items, v)
	}
	writeLibraryData(w, 200, map[string]any{"name": name, "items": items})
}
