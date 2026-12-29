package httpapi

import (
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"iread/server/internal/store"
)

func validSavedFilter(params string) bool {
	if len(params) > 8192 || strings.ContainsAny(params, "#?") {
		return false
	}
	values, err := url.ParseQuery(params)
	if err != nil {
		return false
	}
	for key, fields := range values {
		if len(fields) != 1 || !utf8.ValidString(fields[0]) || strings.IndexFunc(fields[0], unicode.IsControl) >= 0 {
			return false
		}
		field := fields[0]
		switch key {
		case "tag":
			if !validTag(field) {
				return false
			}
		case "q":
			if utf8.RuneCountInString(field) > 500 {
				return false
			}
		case "readingState":
			if !store.ReadingStateValid(field) {
				return false
			}
		case "sort":
			switch field {
			case "title", "updated", "recent-read", "recent-added":
			default:
				return false
			}
		case "format":
			switch field {
			case "mobi", "azw3", "fb2", "fb2.zip", "epub", "pdf", "cbz", "cbr", "md", "txt", "doc", "docx", "rtf", "odt":
			default:
				return false
			}
		case "limit":
			if n, err := strconv.Atoi(field); err != nil || n <= 0 || n > maxBookListLimit {
				return false
			}
		case "shelf":
			kind, value, _ := strings.Cut(field, ":")
			if field != "favorites" && !(kind == "system" && store.BuiltinScopeValid(value) || kind == "collection" && validReaderID(value) || kind == "series" && isValidSeriesName(value)) {
				return false
			}
		default:
			return false
		}
	}
	return true
}

func (h *LibraryHandlers) savedFilters(w http.ResponseWriter, r *http.Request) {
	handle := func(w http.ResponseWriter, r *http.Request) {
		var err error
		switch r.Method {
		case http.MethodPut:
			var input struct {
				Name   string `json:"name"`
				Params string `json:"params"`
			}
			if !readToolJSON(w, r, &input) {
				return
			}
			input.Name = strings.TrimSpace(input.Name)
			if !validTag(input.Name) || !validSavedFilter(input.Params) {
				writeLibraryError(w, r, 400, "invalid_request", "动态书架名称或筛选条件无效", nil)
				return
			}
			err = h.store.SaveFilter(r.Context(), input.Name, input.Params)
		case http.MethodDelete:
			id := r.URL.Query().Get("id")
			if !validReaderID(id) {
				writeLibraryError(w, r, 400, "invalid_request", "动态书架标识无效", nil)
				return
			}
			err = h.store.RemoveFilter(r.Context(), id)
		}
		if errors.Is(err, store.ErrReaderInvalidInput) {
			writeLibraryError(w, r, 409, "limit_reached", "动态书架已达 500 个", nil)
			return
		}
		if err != nil {
			h.internalError(w, r, "更新动态书架失败", err)
			return
		}
		items, err := h.store.SavedFilters(r.Context())
		if err != nil {
			h.internalError(w, r, "读取动态书架失败", err)
			return
		}
		writeLibraryData(w, 200, map[string]any{"items": items})
	}
	switch r.Method {
	case "GET":
		handle(w, r)
	case "PUT", "DELETE":
		h.mutation(handle).ServeHTTP(w, r)
	default:
		methodNotAllowed(w, r, "GET, PUT, DELETE")
	}
}
