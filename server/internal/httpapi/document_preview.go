package httpapi

import (
	"net/http"
	"net/url"
	"strconv"
	"time"

	"iread/server/internal/library"
	"iread/server/internal/reader/document"
)

func documentPreviewHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "private, no-store, no-transform")
	w.Header().Set("X-Content-Type-Options", "nosniff")
}

func (h *LibraryHandlers) getDocumentPreview(w http.ResponseWriter, r *http.Request, bookID string) {
	documentPreviewHeaders(w)
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		return
	}
	preview, apiErr := h.service.GetDocumentPreview(r.Context(), bookID)
	if apiErr != nil {
		h.writeServiceError(w, r, apiErr)
		return
	}
	href := "/api/v1/books/" + preview.BookID + "/versions/" + preview.FileVersion + "/document-preview"
	if preview.PreviewVersion != "" {
		href += "?previewVersion=" + preview.PreviewVersion
	}
	writeLibraryData(w, http.StatusOK, struct {
		library.DocumentPreview
		ContentHref string `json:"contentHref"`
	}{DocumentPreview: preview, ContentHref: href})
}

func (h *LibraryHandlers) getDocumentContent(w http.ResponseWriter, r *http.Request, bookID, originalSHA string) {
	documentPreviewHeaders(w)
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		return
	}
	if !validReaderSHA256(originalSHA) {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "文档版本不存在", nil)
		return
	}
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "文档查询参数无效", nil)
		return
	}
	for _, mode := range []string{"line", "chunk", "excerpt"} {
		values, requested := query[mode]
		if !requested {
			continue
		}
		if r.Method != http.MethodGet || len(query) != 1 || len(values) != 1 {
			writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "请选择一个文档窗口参数", nil)
			return
		}
		number, err := strconv.Atoi(values[0])
		if err != nil || number < 0 || number == 0 && mode != "chunk" {
			writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "文档位置无效", nil)
			return
		}
		data, apiErr := h.service.GetDocumentTextPart(r.Context(), bookID, originalSHA, document.TextTarget{Mode: mode, Number: number})
		if apiErr != nil {
			h.writeServiceError(w, r, apiErr)
			return
		}
		writeLibraryData(w, http.StatusOK, data)
		return
	}
	content, apiErr := h.service.OpenDocumentPreview(r.Context(), bookID, originalSHA, query.Get("previewVersion"))
	if apiErr != nil {
		h.writeServiceError(w, r, apiErr)
		return
	}
	if content.File != nil {
		defer content.File.Close()
	}
	w.Header().Set("Content-Type", content.MediaType)
	w.Header().Set("ETag", `"`+content.ETag+`"`)
	// PDF.js can read the preview in ranges without buffering the entire PDF.
	http.ServeContent(w, r, "document-preview", time.Time{}, content.ReadSeeker)
}

func (h *LibraryHandlers) setDocumentPosition(w http.ResponseWriter, r *http.Request, bookID string) {
	if r.Method != http.MethodPut {
		w.Header().Set("Allow", "PUT")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		return
	}
	var req library.SaveDocumentPosition
	if !readToolJSON(w, r, &req) {
		return
	}
	result, apiErr := h.service.SaveDocumentPosition(r.Context(), bookID, req)
	if apiErr != nil {
		h.writeServiceError(w, r, apiErr)
		return
	}
	writeLibraryData(w, http.StatusOK, result)
}
