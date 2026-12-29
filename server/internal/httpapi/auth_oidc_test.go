package httpapi

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log/slog"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"iread/server/internal/auth"
)

const (
	oidcClientID     = "iread-test"
	oidcClientSecret = "mock-client-secret"
	oidcSubject      = "mock-administrator"
)

type mockOIDCGrant struct {
	query  url.Values
	claims map[string]any
	before func()
}

type mockOIDCProvider struct {
	mux       *http.ServeMux
	server    *httptest.Server
	grants    sync.Map
	nextCode  atomic.Int32
	exchanges atomic.Int32
}

func newMockOIDCProvider(t *testing.T) *mockOIDCProvider {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	provider := &mockOIDCProvider{}
	base64URL := base64.RawURLEncoding
	issuer := func() string { return provider.server.URL }
	mux := http.NewServeMux()
	provider.mux = mux
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		jsonOIDCFixture(w, map[string]any{
			"issuer": issuer(), "authorization_endpoint": issuer() + "/authorize",
			"token_endpoint": issuer() + "/tokens", "jwks_uri": issuer() + "/keys",
			"id_token_signing_alg_values_supported": []string{"RS256"},
		})
	})
	mux.HandleFunc("/keys", func(w http.ResponseWriter, r *http.Request) {
		jsonOIDCFixture(w, map[string]any{"keys": []map[string]string{{
			"kty": "RSA", "kid": "mock", "alg": "RS256", "use": "sig",
			"n": base64URL.EncodeToString(key.N.Bytes()),
			"e": base64URL.EncodeToString(big.NewInt(int64(key.E)).Bytes()),
		}}})
	})
	mux.HandleFunc("/tokens", func(w http.ResponseWriter, r *http.Request) {
		provider.exchanges.Add(1)
		if err := r.ParseForm(); err != nil {
			http.Error(w, "mock-invalid-form", http.StatusBadRequest)
			return
		}
		entry, ok := provider.grants.LoadAndDelete(r.Form.Get("code"))
		if !ok {
			http.Error(w, "mock-provider-token-error-body", http.StatusBadRequest)
			return
		}
		grant := entry.(mockOIDCGrant)
		clientID, secret, basic := r.BasicAuth()
		if !basic {
			clientID, secret = r.Form.Get("client_id"), r.Form.Get("client_secret")
		}
		challenge := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
		if clientID != oidcClientID || secret != oidcClientSecret ||
			base64URL.EncodeToString(challenge[:]) != grant.query.Get("code_challenge") ||
			r.Form.Get("redirect_uri") != grant.query.Get("redirect_uri") {
			http.Error(w, "mock-bad-proof", http.StatusBadRequest)
			return
		}
		if grant.before != nil {
			grant.before()
		}
		claims := map[string]any{
			"iss": issuer(), "aud": oidcClientID, "sub": oidcSubject, "nonce": grant.query.Get("nonce"),
			"iat": time.Now().Unix(), "exp": time.Now().Add(time.Minute).Unix(),
		}
		for name, value := range grant.claims {
			claims[name] = value
		}
		badSignature := claims["test-invalid-signature"] == true
		delete(claims, "test-invalid-signature")
		body, _ := json.Marshal(claims)
		message := base64URL.EncodeToString([]byte(`{"alg":"RS256","kid":"mock"}`)) + "." + base64URL.EncodeToString(body)
		digest := sha256.Sum256([]byte(message))
		signature, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, digest[:])
		if err != nil {
			http.Error(w, "mock-signing-error", http.StatusInternalServerError)
			return
		}
		if badSignature {
			signature[0] ^= 1
		}
		jsonOIDCFixture(w, map[string]string{
			"access_token": "mock-provider-access-token", "refresh_token": "mock-provider-refresh-token", "token_type": "Bearer",
			"id_token": message + "." + base64URL.EncodeToString(signature),
		})
	})
	provider.server = httptest.NewServer(mux)
	t.Cleanup(provider.server.Close)
	return provider
}

func jsonOIDCFixture(w http.ResponseWriter, data any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(data)
}

func enableOIDCTest(t *testing.T, env *testEnv, issuer string) {
	t.Helper()
	login, err := auth.NewOIDC(auth.OIDCConfig{
		Issuer: issuer, ClientID: oidcClientID, ClientSecret: oidcClientSecret, Subject: oidcSubject,
	}, env.publicOrigin, true)
	if err != nil {
		t.Fatal(err)
	}
	env.server.oidc = login
	env.server.logger = slog.New(slog.NewTextHandler(&env.logBuffer, &slog.HandlerOptions{Level: slog.LevelDebug}))
}

func startOIDCTest(t *testing.T, env *testEnv, returnTo string) url.Values {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"returnTo": returnTo})
	response := env.request(http.MethodPost, authOIDCStartPath, string(body), "application/json")
	if response.Code != http.StatusOK {
		t.Fatalf("开始 OIDC = %d, %s", response.Code, response.Body.String())
	}
	data := decodeData[struct{ AuthorizationURL string }](t, response)
	destination, err := url.Parse(data.AuthorizationURL)
	if err != nil || destination.Path != "/authorize" {
		t.Fatalf("OIDC 授权地址无效: %v", err)
	}
	query := destination.Query()
	if query.Get("state") == "" || query.Get("nonce") == "" || query.Get("code_challenge_method") != "S256" ||
		query.Get("code_challenge") == "" || query.Get("scope") != "openid profile" ||
		query.Get("response_type") != "code" || query.Get("redirect_uri") != env.publicOrigin+authOIDCCallbackPath {
		t.Fatal("授权请求缺少预期参数")
	}
	return query
}

func (p *mockOIDCProvider) approve(query url.Values, claims map[string]any, before func()) string {
	code := fmt.Sprintf("mock-code-%d", p.nextCode.Add(1))
	p.grants.Store(code, mockOIDCGrant{query: query, claims: claims, before: before})
	return authOIDCCallbackPath + "?" + url.Values{"code": {code}, "state": {query.Get("state")}}.Encode()
}

func requireOIDCResult(t *testing.T, response *httptest.ResponseRecorder, failed bool, returnTo string) {
	t.Helper()
	if response.Code != http.StatusSeeOther || response.Header().Get("Cache-Control") != "no-store" ||
		response.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("OIDC 回调状态 = %d", response.Code)
	}
	location, err := url.Parse(response.Header().Get("Location"))
	if err != nil || location.IsAbs() || location.Host != "" || location.Path != "/" ||
		(location.Query().Get("oidc") == "failed") != failed || location.Query().Get("returnTo") != returnTo ||
		location.Query().Has("code") || location.Query().Has("state") || location.Query().Has("error_description") {
		t.Fatalf("OIDC 回调跳转未满足契约")
	}
	if failed && responseCookie(response, sessionCookieName) != nil {
		t.Fatal("失败回调不应签发会话")
	}
}

func TestOIDCAvailabilityAndSameOriginCSRF(t *testing.T) {
	env := newTestEnv(t)
	provider := newMockOIDCProvider(t)
	env.fetchStatus()
	if response := env.request(http.MethodPost, authOIDCStartPath, "{}", "application/json"); response.Code != http.StatusNotFound {
		t.Fatalf("默认关闭 start = %d", response.Code)
	}
	if response := env.request(http.MethodGet, authOIDCCallbackPath, "", ""); response.Code != http.StatusNotFound {
		t.Fatalf("默认关闭 callback = %d", response.Code)
	}
	enableOIDCTest(t, env, provider.server.URL)
	if status := env.fetchStatus(); !status.OIDCEnabled || status.Initialized || status.PasswordConfigured {
		t.Fatal("未初始化时应提供 OIDC 入口")
	}
	for _, header := range []string{"Origin", csrfHeaderName} {
		response := env.do(http.MethodPost, authOIDCStartPath, "{}", "application/json", func(request *http.Request) {
			request.Header.Set(header, "invalid")
		})
		if response.Code != http.StatusForbidden {
			t.Fatalf("无有效 %s 的 start = %d", header, response.Code)
		}
	}
	env.server.devNoAuth = true
	if status := env.fetchStatus(); !status.DevNoAuth || status.OIDCEnabled {
		t.Fatalf("开发免认证未覆盖 OIDC 启用状态: %+v", status)
	}
	if response := env.request(http.MethodPost, authOIDCStartPath, "{}", "application/json"); response.Code != http.StatusNotFound {
		t.Fatalf("开发免认证 start = %d", response.Code)
	}
}

func TestOIDCCallbackSessionAndFailures(t *testing.T) {
	env := newAuthenticatedTestEnv(t)
	provider := newMockOIDCProvider(t)
	enableOIDCTest(t, env, provider.server.URL)
	env.logout()
	env.fetchStatus()
	const returnTo = "/library?view=grid#shelf"

	for _, test := range []struct {
		name   string
		claims map[string]any
	}{
		{"wrong-subject", map[string]any{"sub": oidcSubject + "-different"}},
		{"wrong-issuer", map[string]any{"iss": provider.server.URL + "/different"}},
		{"wrong-audience", map[string]any{"aud": "another-client"}},
		{"additional-audience", map[string]any{"aud": []string{oidcClientID, "another-client"}, "azp": oidcClientID}},
		{"wrong-azp", map[string]any{"azp": "another-client"}},
		{"wrong-nonce", map[string]any{"nonce": "invalid-nonce"}},
		{"expired-token", map[string]any{"exp": time.Now().Add(-time.Minute).Unix()}},
		{"invalid-signature", map[string]any{"test-invalid-signature": true}},
	} {
		t.Run(test.name, func(t *testing.T) {
			callback := provider.approve(startOIDCTest(t, env, returnTo), test.claims, nil)
			requireOIDCResult(t, env.request(http.MethodGet, callback, "", ""), true, returnTo)
			attempts := provider.exchanges.Load()
			requireOIDCResult(t, env.request(http.MethodGet, callback, "", ""), true, "")
			if provider.exchanges.Load() != attempts {
				t.Fatal("重放不应访问 token 端点")
			}
		})
	}

	query := startOIDCTest(t, env, "//example.invalid/redirect")
	cancelled := authOIDCCallbackPath + "?" + url.Values{
		"state": {query.Get("state")}, "error": {"access_denied"}, "error_description": {"mock-provider-private-detail"},
	}.Encode()
	requireOIDCResult(t, env.request(http.MethodGet, cancelled, "", ""), true, "")
	replayed := provider.approve(query, nil, nil)
	requireOIDCResult(t, env.request(http.MethodGet, replayed, "", ""), true, "")

	query = startOIDCTest(t, env, returnTo)
	expired := provider.approve(query, nil, nil)
	now := env.server.now
	env.server.now = func() time.Time { return now().Add(6 * time.Minute) }
	requireOIDCResult(t, env.request(http.MethodGet, expired, "", ""), true, returnTo)
	env.server.now = now

	query = startOIDCTest(t, env, returnTo)
	callbackURL := provider.approve(query, map[string]any{"azp": oidcClientID}, nil)
	foreignBrowser := env.do(http.MethodGet, callbackURL, "", "", func(request *http.Request) {
		request.Header.Del("Cookie")
	})
	requireOIDCResult(t, foreignBrowser, true, "")
	response := env.request(http.MethodGet, callbackURL, "", "")
	requireOIDCResult(t, response, false, returnTo)
	requireCookie(t, responseCookie(response, sessionCookieName), sessionCookieName)
	sessionID := auth.HashToken(env.sessionCookieToken())
	session, found, err := env.store.GetSession(context.Background(), sessionID)
	if err != nil || !found || session.UserID != "admin" {
		t.Fatalf("OIDC 会话未归唯一管理员: found=%t, err=%v", found, err)
	}
	if status := env.fetchStatus(); !status.Authenticated || !status.OIDCEnabled || !status.PasswordConfigured {
		t.Fatal("OIDC Cookie 未通过标准认证读取")
	}
	if response := env.logout(); response.Code != http.StatusNoContent || env.fetchStatus().Authenticated {
		t.Fatal("本地退出未撤销 OIDC 会话")
	}

	if env.login(testAdminPassword).Code != http.StatusOK {
		t.Fatal("已有密码被 OIDC 登录覆盖")
	}
	for _, output := range []string{env.logBuffer.String(), response.Body.String(), response.Header().Get("Location")} {
		for _, private := range []string{oidcClientSecret, "mock-code-", "mock-provider-access-token", "mock-provider-refresh-token", "mock-provider-private-detail"} {
			if strings.Contains(output, private) {
				t.Fatal("发现提供方私有数据外泄")
			}
		}
	}
}

func TestOIDCDoesNotSignInAfterPreAuthEndsDuringExchange(t *testing.T) {
	for _, endBy := range []string{"local-password", "logout"} {
		t.Run(endBy, func(t *testing.T) {
			env := newAuthenticatedTestEnv(t)
			provider := newMockOIDCProvider(t)
			enableOIDCTest(t, env, provider.server.URL)
			env.logout()
			env.fetchStatus()
			started, release := make(chan struct{}), make(chan struct{})
			var unblock sync.Once
			defer unblock.Do(func() { close(release) })
			callbackURL := provider.approve(startOIDCTest(t, env, "/"), nil, func() {
				close(started)
				<-release
			})
			result := make(chan *httptest.ResponseRecorder, 1)
			go func() { result <- env.request(http.MethodGet, callbackURL, "", "") }()
			select {
			case <-started:
			case <-time.After(time.Second * 3):
				t.Fatal("没有进入 OIDC token exchange")
			}
			if endBy == "local-password" {
				if env.login(testAdminPassword).Code != http.StatusOK {
					t.Fatal("OIDC 回调等待时密码登录失败")
				}
			} else if env.logout().Code != http.StatusNoContent {
				t.Fatal("OIDC 回调等待时退出失败")
			}
			unblock.Do(func() { close(release) })
			requireOIDCResult(t, <-result, true, "")
		})
	}
}

func TestOIDCDiscoveryFailureKeepsPasswordLogin(t *testing.T) {
	env := newAuthenticatedTestEnv(t)
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "mock-provider-error-body", http.StatusServiceUnavailable)
	}))
	defer provider.Close()
	enableOIDCTest(t, env, provider.URL)
	env.logout()
	env.fetchStatus()
	response := env.request(http.MethodPost, authOIDCStartPath, "{}", "application/json")
	if response.Code != http.StatusServiceUnavailable || strings.Contains(response.Body.String(), "mock-provider-error-body") ||
		strings.Contains(env.logBuffer.String(), "mock-provider-error-body") {
		t.Fatal("发现错误未安全回退")
	}
	if env.login(testAdminPassword).Code != http.StatusOK || !env.fetchStatus().Authenticated {
		t.Fatal("提供方不可用不应影响密码登录")
	}
}

func TestOIDCFirstLoginAndFirstPassword(t *testing.T) {
	env := newSetupTokenTestEnv(t, "test-install-token")
	provider := newMockOIDCProvider(t)
	enableOIDCTest(t, env, provider.server.URL)
	env.fetchStatus()
	setup := func() int {
		return env.request(http.MethodPost, authSetupPath, authSetupBody(testAdminPassword, env.setupToken), "application/json").Code
	}
	password := func(value string) int {
		return env.request(http.MethodPost, authPasswordPath, authPasswordBody(value), "application/json").Code
	}
	if setup() != 409 || password(testAdminPassword) != 401 {
		t.Fatal("新库不得绕过 OIDC")
	}
	for _, invalid := range []map[string]any{{"sub": "different"}, {"aud": "different"}, {"iss": "wrong"}, {"test-invalid-signature": true}} {
		callback := provider.approve(startOIDCTest(t, env, "/library"), invalid, nil)
		requireOIDCResult(t, env.request(http.MethodGet, callback, "", ""), true, "/library")
		if status := env.fetchStatus(); status.Initialized || status.Authenticated || status.PasswordConfigured || status.SetupTokenRequired {
			t.Fatal("验证失败时不得初始化")
		}
	}
	callback := provider.approve(startOIDCTest(t, env, "/library"), nil, nil)
	requireOIDCResult(t, env.request(http.MethodGet, callback, "", ""), false, "/library")
	if status := env.fetchStatus(); !status.Authenticated || !status.Initialized || status.PasswordConfigured || !status.OIDCEnabled {
		t.Fatal("首次 OIDC 登录未得到无密码管理员会话")
	}
	if env.logout().Code != 204 {
		t.Fatal("退出失败")
	}
	env.reopen()
	if status := env.fetchStatus(); !status.Initialized || status.OIDCEnabled || status.PasswordConfigured {
		t.Fatal("关闭 OIDC 后状态错误")
	}
	if setup() != 409 || env.login("").Code != 401 || env.login(testAdminPassword).Code != 401 {
		t.Fatal("无密码账号错误接受本地登录或 setup")
	}
	enableOIDCTest(t, env, provider.server.URL)
	requireOIDCResult(t, env.request(http.MethodGet, callback, "", ""), true, "")
	callback = provider.approve(startOIDCTest(t, env, "/library"), nil, nil)
	requireOIDCResult(t, env.request(http.MethodGet, callback, "", ""), false, "/library")
	env.fetchStatus()
	for _, header := range []string{"Origin", csrfHeaderName} {
		rec := env.do(http.MethodPost, authPasswordPath, authPasswordBody(testAdminPassword), "application/json", func(r *http.Request) { r.Header.Del(header) })
		if rec.Code != 403 {
			t.Fatalf("缺少 %s 的密码写入 = %d", header, rec.Code)
		}
	}
	if password("short") != 400 {
		t.Fatal("未校验密码强度")
	}
	type attempt struct {
		password string
		status   int
	}
	results := make(chan attempt, 2)
	for _, value := range []string{testAdminPassword, testAdminPassword + "2"} {
		go func(v string) { results <- attempt{v, password(v)} }(value)
	}
	first, second := <-results, <-results
	if first.status != 200 {
		first, second = second, first
	}
	if first.status != 200 || second.status != 409 || password(second.password) != 409 || !env.fetchStatus().PasswordConfigured {
		t.Fatal("并发补设应仅成功一次")
	}
	env.logout()
	env.reopen()
	env.fetchStatus()
	if env.login(second.password).Code != 401 || env.login(first.password).Code != 200 {
		t.Fatal("重开应仅接受首次设置的密码")
	}
}

func TestOIDCInvalidConfigAndDevMode(t *testing.T) {
	env := newTestEnv(t)
	env.server.oidcConfigError = true
	if status := env.fetchStatus(); status.OIDCEnabled || !status.OIDCConfigError {
		t.Fatal("应提示配置错误")
	}
	if env.request(http.MethodPost, authSetupPath, authPasswordBody(testAdminPassword), "application/json").Code != 409 {
		t.Fatal("错误配置未阻止初始化")
	}
	env.server.oidcConfigError = false
	env.setupAdmin(t, testAdminPassword)
	env.logout()
	env.server.oidcConfigError = true
	env.fetchStatus()
	if env.login(testAdminPassword).Code != 200 {
		t.Fatal("配置错误阻止已有密码登录")
	}
	env.server.devNoAuth = true
	if env.request(http.MethodPost, authPasswordPath, authPasswordBody(testAdminPassword), "application/json").Code != 401 {
		t.Fatal("免认证模式不能补设密码")
	}
}

// 两个独立浏览器在空库发起授权，同时回调。通过真实 HTTP 监听器验证 Cookie 与重定向。
func TestOIDCConcurrentBootstrapHTTP(t *testing.T) {
	env := newTestEnv(t)
	provider := newMockOIDCProvider(t)
	enableOIDCTest(t, env, provider.server.URL)
	api := httptest.NewServer(env.handler)
	defer api.Close()
	client := api.Client()
	client.Timeout = 10 * time.Second
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	requests := make([]*http.Request, 2)
	for i := range requests {
		browser := &testEnv{t: t, handler: env.handler, publicOrigin: env.publicOrigin}
		browser.fetchStatus()
		link := provider.approve(startOIDCTest(t, browser, "/library"), nil, nil)
		req, err := http.NewRequest(http.MethodGet, api.URL+link, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.AddCookie(browser.preAuthCookie)
		requests[i] = req
	}
	start := make(chan struct{})
	results := make(chan *http.Response, 2)
	for _, req := range requests {
		go func(request *http.Request) {
			<-start
			resp, err := client.Do(request)
			if err != nil {
				t.Errorf("回调请求失败: %T", err)
			}
			results <- resp
		}(req)
	}
	close(start)
	for range requests {
		resp := <-results
		if resp == nil {
			continue
		}
		resp.Body.Close()
		if resp.StatusCode != 303 || resp.Header.Get("Location") != "/?returnTo=%2Flibrary" {
			t.Error("回调未返回书库")
		}
		req, err := http.NewRequest(http.MethodGet, api.URL+authStatusPath, nil)
		if err != nil {
			t.Fatal(err)
		}
		for _, cookie := range resp.Cookies() {
			if cookie.Name == sessionCookieName {
				req.AddCookie(cookie)
			}
		}
		status, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var result struct{ Data authStatusResponse }
		err = json.NewDecoder(status.Body).Decode(&result)
		status.Body.Close()
		if err != nil || !result.Data.Authenticated || result.Data.PasswordConfigured {
			t.Fatal("会话未生效")
		}
	}
	active, err := env.store.ActiveSessions(context.Background(), "admin", time.Now())
	if err != nil || len(active) != 2 {
		t.Fatal("管理员应有两个独立会话")
	}
}
