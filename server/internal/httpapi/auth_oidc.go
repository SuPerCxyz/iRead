package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"iread/server/internal/auth"
	"iread/server/internal/store"
)

const (
	authOIDCStartPath    = "/api/v1/auth/oidc/start"
	authOIDCCallbackPath = auth.OIDCCallbackPath
	oidcCallbackTimeout  = 10 * time.Second
	maxOIDCCallbackQuery = 32 << 10
	maxOIDCReturnTarget  = 4 << 10
)

func (s *Server) handleOIDCStart(w http.ResponseWriter, r *http.Request) {
	if s.oidc == nil || s.devNoAuth {
		s.handleAPINotFound(w, r)
		return
	}
	if r.Method != http.MethodPost {
		methodNotAllowed(w, r, "POST")
		return
	}
	state := requestAuthFromContext(r.Context())
	if state.session != nil || state.preAuth == nil {
		s.writeAPIError(w, r, http.StatusConflict, "oidc_not_available", "当前无法开始 OIDC 登录", nil)
		return
	}
	initialized, err := s.store.AdminExists(r.Context())
	if err != nil {
		s.internalError(w, r, "读取管理员初始化状态失败", err)
		return
	}
	if !initialized {
		s.writeAPIError(w, r, http.StatusConflict, "not_initialized", "管理员尚未初始化", nil)
		return
	}
	var request struct {
		ReturnTo string `json:"returnTo"`
	}
	if !s.readAuthJSON(w, r, &request) {
		return
	}
	authorizationURL, err := s.oidc.Start(r.Context(), state.preAuth.ID, localOIDCReturnTarget(request.ReturnTo), s.now(), state.preAuth.ExpiresAt)
	if err != nil {
		s.writeAPIError(w, r, http.StatusServiceUnavailable, "oidc_unavailable", "暂时无法开始 OIDC 登录，请重试或使用密码登录", nil)
		return
	}
	s.writeData(w, http.StatusOK, map[string]string{"authorizationUrl": authorizationURL})
}

func (s *Server) handleOIDCCallback(w http.ResponseWriter, r *http.Request) {
	if s.oidc == nil || s.devNoAuth {
		s.handleAPINotFound(w, r)
		return
	}
	if r.Method != http.MethodGet {
		methodNotAllowed(w, r, "GET")
		return
	}
	state := requestAuthFromContext(r.Context())
	if state.session != nil || state.preAuth == nil || len(r.URL.RawQuery) > maxOIDCCallbackQuery {
		redirectOIDCResult(w, r, "", true)
		return
	}
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(query["state"]) != 1 {
		redirectOIDCResult(w, r, "", true)
		return
	}
	attempt, valid := s.oidc.TakeAttempt(state.preAuth.ID, query.Get("state"), s.now())
	if attempt == nil {
		redirectOIDCResult(w, r, "", true)
		return
	}
	if !valid || query.Has("error") || len(query["code"]) != 1 || query.Get("code") == "" {
		redirectOIDCResult(w, r, attempt.ReturnTo, true)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), oidcCallbackTimeout)
	defer cancel()
	if err := s.oidc.Verify(ctx, attempt, query.Get("code")); err != nil {
		redirectOIDCResult(w, r, attempt.ReturnTo, true)
		return
	}
	now := s.now()
	if attempt.Expired(now) {
		redirectOIDCResult(w, r, attempt.ReturnTo, true)
		return
	}
	session, _, cookie, err := newSessionRecord(now, r.UserAgent())
	if err != nil {
		s.internalError(w, r, "创建 OIDC 会话失败", err)
		return
	}
	if err := s.store.CreateOIDCSession(r.Context(), session, state.preAuth.ID); err != nil {
		if !errors.Is(err, store.ErrPreAuthExpired) {
			s.logger.Warn("保存 OIDC 会话失败", "requestId", requestIDFromRequest(r))
		}
		redirectOIDCResult(w, r, attempt.ReturnTo, true)
		return
	}
	s.setSessionCookie(w, cookie, now)
	s.clearPreAuthCookie(w)
	redirectOIDCResult(w, r, attempt.ReturnTo, false)
}

func localOIDCReturnTarget(raw string) string {
	if !strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, "//") || len(raw) > maxOIDCReturnTarget {
		return ""
	}
	target, err := url.Parse(raw)
	if err != nil || target.IsAbs() || target.Host != "" || strings.HasPrefix(target.Path, "//") ||
		strings.ContainsAny(target.Path, "\\\r\n") {
		return ""
	}
	return raw
}

// 只重定向回应用根路径，最终页面使用前端既有的 safeReturnTo 白名单。
func redirectOIDCResult(w http.ResponseWriter, r *http.Request, returnTo string, failed bool) {
	query := url.Values{}
	if returnTo != "" && returnTo != "/" {
		query.Set("returnTo", returnTo)
	}
	if failed {
		query.Set("oidc", "failed")
	}
	target := "/"
	if len(query) != 0 {
		target += "?" + query.Encode()
	}
	http.Redirect(w, r, target, http.StatusSeeOther)
}
