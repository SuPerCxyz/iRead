package httpapi

import "net/http"

func (h *LibraryHandlers) backupManifest(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		methodNotAllowed(w, r, "GET")
		return
	}
	manifest, err := h.service.BackupManifest(r.PathValue("id"))
	if err != nil {
		writeLibraryError(w, r, 404, "not_found", "找不到有效备份清单", nil)
		return
	}
	w.Header().Set("Content-Disposition", `attachment; filename="iread-manifest.json"`)
	writeLibraryData(w, 200, manifest)
}

func (h *LibraryHandlers) backups(w http.ResponseWriter, r *http.Request) {
	status := func(code int) {
		result, err := h.service.BackupStatus()
		if err != nil {
			writeLibraryError(w, r, 500, "backup_unavailable", "无法读取备份目录", nil)
			return
		}
		writeLibraryData(w, code, result)
	}
	switch r.Method {
	case http.MethodGet:
		status(200)
	case http.MethodPost:
		h.mutation(func(w http.ResponseWriter, r *http.Request) {
			var input struct {
				Operation string `json:"operation"`
				ID        string `json:"id"`
			}
			if !readToolJSON(w, r, &input) {
				return
			}
			if apiErr := h.service.RequestBackup(input.Operation, input.ID); apiErr != nil {
				h.writeServiceError(w, r, apiErr)
				return
			}
			status(202)
		}).ServeHTTP(w, r)
	default:
		methodNotAllowed(w, r, "GET, POST")
	}
}
