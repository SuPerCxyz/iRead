package httpapi

import (
	"context"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

func (h *LibraryHandlers) searchIndex(w http.ResponseWriter, r *http.Request) {
	report := func(code int) {
		status, err := h.service.SearchStatus(r.Context())
		if err != nil {
			h.internalError(w, r, "查询索引失败", err)
			return
		}
		writeLibraryData(w, code, status)
	}
	switch r.Method {
	case http.MethodGet:
		report(200)
	case http.MethodPost:
		h.mutation(func(w http.ResponseWriter, r *http.Request) {
			if apiErr := h.service.StartSearch(r.Context()); apiErr != nil {
				h.writeServiceError(w, r, apiErr)
				return
			}
			report(202)
		}).ServeHTTP(w, r)
	default:
		methodNotAllowed(w, r, "GET, POST")
	}
}
func (h *LibraryHandlers) searchText(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		methodNotAllowed(w, r, "GET")
		return
	}
	args := r.URL.Query()
	query := strings.TrimSpace(args.Get("q"))
	before := int64(math.MaxInt64)
	if args.Has("before") {
		value, err := strconv.ParseInt(args.Get("before"), 10, 64)
		if err != nil || value <= 0 {
			writeLibraryError(w, r, 400, "invalid_request", "搜索游标无效", nil)
			return
		}
		before = value
	}
	if query == "" || !utf8.ValidString(query) || utf8.RuneCountInString(query) > 120 || strings.ContainsRune(query, 0) {
		writeLibraryError(w, r, 400, "invalid_request", "输入 1–120 个字符进行搜索", nil)
		return
	}
	const limit = 50
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	hits, err := h.store.SearchText(ctx, query, before, limit+1)
	if err != nil {
		h.internalError(w, r, "检索正文失败", err)
		return
	}
	var next *string
	if len(hits) > limit {
		hits = hits[:limit]
		key := strconv.FormatInt(hits[limit-1].ID, 10)
		next = &key
	}
	writeLibraryData(w, 200, map[string]any{"items": hits, "next": next})
}
