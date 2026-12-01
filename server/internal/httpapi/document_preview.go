package httpapi

import (
	"net/http"
	"time"

	"iread/server/internal/library"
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
	content, apiErr := h.service.OpenDocumentPreview(r.Context(), bookID, originalSHA, r.URL.Query().Get("previewVersion"))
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
