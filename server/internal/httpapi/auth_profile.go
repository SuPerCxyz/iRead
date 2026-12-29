package httpapi

import (
	"net/http"
	"sync"
	"time"

	"iread/server/internal/auth"
	"iread/server/internal/store"
)

const (
	authAvatarPath   = "/api/v1/auth/avatar"
	maxLoginProfiles = 128
)

type authProfile struct {
	Method            string `json:"method"`
	Name              string `json:"name,omitempty"`
	PreferredUsername string `json:"preferredUsername,omitempty"`
	AvatarURL         string `json:"avatarUrl,omitempty"`
}

type loginProfile struct {
	info    authProfile
	image   []byte
	expires time.Time
}

// 资料仅在当前进程内保留。会话有效性始终由 apiGuard 查询数据库判断。
type profileCache struct {
	mu      sync.Mutex
	entries map[string]loginProfile
}

func (c *profileCache) remember(session store.SessionRecord, method string, data auth.OIDCProfile) *authProfile {
	profile := authProfile{Method: method, Name: data.Name, PreferredUsername: data.PreferredUsername}
	if len(data.Avatar) > 0 {
		profile.AvatarURL = authAvatarPath
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.entries == nil {
		c.entries = make(map[string]loginProfile)
	}
	oldest := ""
	for id, item := range c.entries {
		if !session.CreatedAt.Before(item.expires) {
			delete(c.entries, id)
			continue
		}
		if oldest == "" || item.expires.Before(c.entries[oldest].expires) {
			oldest = id
		}
	}
	if len(c.entries) >= maxLoginProfiles {
		delete(c.entries, oldest)
	}
	c.entries[session.ID] = loginProfile{info: profile, image: data.Avatar, expires: session.AbsoluteExpiresAt}
	return &profile
}

func (c *profileCache) forget(id string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.entries, id)
}

func (c *profileCache) current(id string) loginProfile {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.entries[id]
}

func (s *Server) sessionProfile(id string, hasPassword bool) *authProfile {
	info := s.profiles.current(id).info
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
	data := s.profiles.current(state.session.ID).image
	if len(data) == 0 {
		s.handleAPINotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	_, _ = w.Write(data)
}
