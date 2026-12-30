package httpapi

import (
	"bytes"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"iread/server/internal/auth"
)

const testAvatarRoute = "/api/users/" + oidcSubject + "/profile-picture.png"

func TestOIDCProfileSessionHTTP(t *testing.T) {
	env := newTestEnv(t)
	provider := newMockOIDCProvider(t)
	enableOIDCTest(t, env, provider.server.URL)
	var calls atomic.Int32
	provider.mux.HandleFunc(testAvatarRoute, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Method != "GET" || r.URL.RawQuery != "" || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" || r.Referer() != "" {
			t.Error("头像请求含凭据或不符合约定")
		}
		w.Header().Set("Content-Type", "image/png")
		_ = png.Encode(w, image.NewGray(image.Rect(0, 0, 300, 180)))
	})
	env.fetchStatus()
	claims := map[string]any{"name": " 陈\n序 ", "preferred_username": "\u202eReader", "picture": provider.server.URL + testAvatarRoute}
	callback := provider.approve(startOIDCTest(t, env, "/library"), claims, nil)
	requireOIDCResult(t, env.request(http.MethodGet, callback, "", ""), false, "/library")
	for range 2 {
		status := env.fetchStatus()
		p := status.Profile
		if p == nil || p.Method != "oidc" || p.Name != "陈序" || p.PreferredUsername != "Reader" || p.AvatarURL != authAvatarPath {
			t.Fatal("已验证的显示资料未保留")
		}
	}
	server := httptest.NewServer(env.handler)
	defer server.Close()
	get := func(cookie *http.Cookie, want int) {
		req, err := http.NewRequest(http.MethodGet, server.URL+authAvatarPath, nil)
		if err != nil {
			t.Fatal(err)
		}
		if cookie != nil {
			req.AddCookie(cookie)
		}
		res, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != want || res.Header.Get("Cache-Control") != "no-store" {
			t.Fatalf("头像响应 %d", res.StatusCode)
		}
		if want != 200 {
			return
		}
		data, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		cfg, err := png.DecodeConfig(bytes.NewReader(data))
		if err != nil || cfg.Width != 128 || cfg.Height != 128 || res.Header.Get("Cross-Origin-Resource-Policy") != "same-origin" {
			t.Fatal("头像未安全重编码")
		}
	}
	original := env.sessionCookie
	get(nil, 401)
	get(original, 200)
	if calls.Load() != 1 {
		t.Fatal("重复下载头像")
	}
	server.Close()
	env.reopen()
	server = httptest.NewServer(env.handler)
	defer server.Close()
	if p := env.fetchStatus().Profile; p == nil || p.Method != "oidc" || p.AvatarURL != authAvatarPath || p.Name != "陈序" || p.PreferredUsername != "Reader" {
		t.Fatal("重启后资料丢失")
	}
	get(original, 200)
	if calls.Load() != 1 {
		t.Fatal("重启后重复读取头像")
	}
	enableOIDCTest(t, env, provider.server.URL)
	env.setSessionCookieValue("")
	env.fetchStatus()
	second := provider.approve(startOIDCTest(t, env, "/library"), map[string]any{"name": "换名"}, nil)
	requireOIDCResult(t, env.request(http.MethodGet, second, "", ""), false, "/library")
	if p := env.fetchStatus().Profile; p.Name != "换名" || p.AvatarURL != "" {
		t.Fatal("新会话混入旧资料")
	}
	if rec := env.request(http.MethodGet, authAvatarPath, "", ""); rec.Code != 404 {
		t.Fatal("新会话可读取旧头像")
	}
	get(original, 200)
	if env.logout().Code != 204 {
		t.Fatal("第二个会话退出失败")
	}
	env.setSessionCookieValue(original.Value)
	if env.fetchStatus().Profile.Name != "陈序" {
		t.Fatal("新会话影响旧资料")
	}
	get(original, 200)
	if env.logout().Code != 204 {
		t.Fatal("退出失败")
	}
	get(original, 401)
	if env.fetchStatus().Profile != nil || strings.Contains(env.logBuffer.String(), testAvatarRoute) {
		t.Fatal("资料泄露")
	}
}

func TestOIDCProfileFallbackAndBoundaries(t *testing.T) {
	env := newAuthenticatedTestEnv(t)
	provider := newMockOIDCProvider(t)
	enableOIDCTest(t, env, provider.server.URL)
	if env.fetchStatus().Profile.Method != "password" {
		t.Fatal("应识别本地登录")
	}
	env.logout()
	env.fetchStatus()
	var requests, foreign atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { foreign.Add(1) }))
	defer other.Close()
	provider.mux.HandleFunc(testAvatarRoute, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		switch requests.Add(1) {
		case 1:
			http.Redirect(w, r, other.URL, 302)
		case 2:
			_, _ = w.Write([]byte("<svg/>"))
		case 3:
			_ = png.Encode(w, image.NewGray(image.Rect(0, 0, 2049, 1)))
		case 4:
			_, _ = w.Write(make([]byte, 1<<20+1))
		}
	})
	valid := provider.server.URL + testAvatarRoute
	bad := provider.approve(startOIDCTest(t, env, "/library"), map[string]any{"sub": "bad", "picture": valid}, nil)
	requireOIDCResult(t, env.request(http.MethodGet, bad, "", ""), true, "/library")
	if requests.Load() != 0 {
		t.Fatal("身份未验证不得拉取头像")
	}
	for _, picture := range []string{other.URL + testAvatarRoute, valid + "?token=x", strings.Replace(valid, oidcSubject, "another", 1), valid, valid, valid, valid} {
		callback := provider.approve(startOIDCTest(t, env, "/library"), map[string]any{"name": "Example", "preferred_username": false, "picture": picture}, nil)
		requireOIDCResult(t, env.request(http.MethodGet, callback, "", ""), false, "/library")
		p := env.fetchStatus().Profile
		if p == nil || p.Name != "Example" || p.AvatarURL != "" || p.PreferredUsername != "" {
			t.Fatal("头像失败不应影响其他资料")
		}
		id := auth.HashToken(env.sessionCookieToken())
		env.logout()
		if p, err := env.store.GetSessionProfile(t.Context(), id, env.server.now(), true); err != nil || p.Method != "" {
			t.Fatal("退出仍有资料")
		}
		env.fetchStatus()
	}
	if requests.Load() != 4 || foreign.Load() != 0 {
		t.Fatal("头像来源或跳转边界异常")
	}
	if env.login(testAdminPassword).Code != 200 || env.fetchStatus().Profile.Method != "password" {
		t.Fatal("密码会话资料不符")
	}
	env.reopen()
	enableOIDCTest(t, env, provider.server.URL)
	if p := env.fetchStatus().Profile; p.Method != "password" || p.Name != "" || p.AvatarURL != "" {
		t.Fatal("重启后密码会话应保持独立")
	}
}
