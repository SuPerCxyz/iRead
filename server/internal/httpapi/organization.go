package httpapi

import (
	"io"
	"mime"
	"net/http"
	"strings"
	"unicode/utf8"

	"iread/server/internal/store"
)

type organizationData struct {
	Version int                      `json:"version"`
	Items   []store.OrganizationItem `json:"items"`
	Apply   *bool                    `json:"apply,omitempty"`
}

func (d organizationData) valid() bool {
	if d.Version != 1 || d.Items == nil || d.Apply == nil || len(d.Items) > 50000 {
		return false
	}
	seen := make(map[string]bool)
	count := 0
	for _, item := range d.Items {
		if !validReaderSHA256(item.SHA256) || seen[item.SHA256] {
			return false
		}
		seen[item.SHA256] = true
		count += len(item.Tags)
		if count > 100000 {
			return false
		}
		for _, tag := range item.Tags {
			if !validTag(tag) || strings.TrimSpace(tag) != tag {
				return false
			}
		}
	}
	return true
}

func (h *LibraryHandlers) organization(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		items, err := h.store.Organization(r.Context())
		if err != nil {
			h.internalError(w, r, "导出整理数据失败", err)
			return
		}
		writeLibraryData(w, 200, organizationData{Version: 1, Items: items})
	case http.MethodPost:
		h.mutation(h.mergeOrganization).ServeHTTP(w, r)
	default:
		methodNotAllowed(w, r, "GET, POST")
	}
}
func (h *LibraryHandlers) mergeOrganization(w http.ResponseWriter, r *http.Request) {
	media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	var input organizationData
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16<<20))
	if media != "application/json" || err != nil || !utf8.Valid(body) || decodeStrictJSON(body, &input) != nil || !input.valid() {
		writeLibraryError(w, r, 400, "invalid_request", "整理数据无效或超限，请检查版本、原件标识和标签", nil)
		return
	}
	result, err := h.store.MergeOrganization(r.Context(), input.Items, *input.Apply)
	if err != nil {
		h.internalError(w, r, "导入整理数据失败", err)
		return
	}
	writeLibraryData(w, 200, result)
}
