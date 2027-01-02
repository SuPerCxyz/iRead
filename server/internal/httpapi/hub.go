package httpapi

import (
	"errors"
	"iread/server/internal/store"
	"net/http"
)

func (s *Server) readingHub(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	switch r.Method {
	case "POST":
		var a store.HubAction
		if !readToolJSON(w, r, &a) {
			return
		}
		if err := s.store.UpdateHub(r.Context(), a, s.now()); err != nil {
			if errors.Is(err, store.ErrHubInput) {
				s.writeAPIError(w, r, 400, "invalid_request", err.Error(), nil)
			} else {
				s.internalError(w, r, "无法保存阅读设置", err)
			}
			return
		}
		s.writeData(w, 200, true)
	case "GET":
		data, err := s.store.ReadingHub(r.Context(), s.now(), r.URL.Query().Get("catalog") == "1")
		if err != nil {
			s.internalError(w, r, "读取失败", err)
			return
		}
		s.writeData(w, 200, data)
	default:
		s.writeAPIError(w, r, 405, "invalid_request", "不支持该操作", nil)
	}
}
