package httpapi

import (
	"net/http"

	"iread/server/internal/store"
)

const authAvatarPath = "/api/v1/auth/avatar"

type authProfile struct {
	Method            string `json:"method"`
	Name              string `json:"name,omitempty"`
	PreferredUsername string `json:"preferredUsername,omitempty"`
	AvatarURL         string `json:"avatarUrl,omitempty"`
}

func sessionProfile(p store.SessionProfile, hasPassword bool) *authProfile {
	info := authProfile{Method: p.Method, Name: p.Name, PreferredUsername: p.PreferredUsername}
	if p.HasAvatar {
		info.AvatarURL = authAvatarPath
	}
	if info.Method == "" {
		info.Method = "unknown"
		if !hasPassword {
			info.Method = "oidc"
		}
	}
	return &info
}

func (s *Server) handleAuthAvatar(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		methodNotAllowed(w, r, "GET")
		return
	}
	state := requestAuthFromContext(r.Context())
	if state.session == nil {
		s.handleAPINotFound(w, r)
		return
	}
	p, err := s.store.GetSessionProfile(r.Context(), state.session.ID, s.now(), true)
	if err != nil {
		s.internalError(w, r, "读取会话头像失败", err)
		return
	}
	data := p.Avatar
	if len(data) == 0 {
		s.handleAPINotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	_, _ = w.Write(data)
}
