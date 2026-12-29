package auth

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

const (
	OIDCCallbackPath     = "/api/v1/auth/oidc/callback"
	oidcAttemptTTL       = 5 * time.Minute
	oidcRequestTimeout   = 8 * time.Second
	oidcMaxAttempts      = 1024
	oidcMaxResponseBytes = 1 << 20
)

var (
	ErrOIDCUnavailable = errors.New("OIDC 提供方暂不可用")
	ErrOIDCInvalid     = errors.New("OIDC 登录验证未通过")
)

type OIDCConfig struct {
	Issuer       string
	ClientID     string
	ClientSecret string
	Subject      string
}

type OIDC struct {
	config            OIDCConfig
	redirectURL       string
	allowLoopbackHTTP bool
	client            *http.Client
	mu                sync.Mutex
	attempts          map[string]*OIDCAttempt
}

// OIDCAttempt 只在短期内存中保存，绑定既有预认证 Cookie 的摘要。
type OIDCAttempt struct {
	ReturnTo  string
	stateHash string
	nonceHash string
	pkce      string
	expiresAt time.Time
	oauth     oauth2.Config
	verifier  *oidc.IDTokenVerifier
}

// NewOIDC 只验证本地配置，提供方不可达也不会影响应用启动或密码登录。
func NewOIDC(cfg OIDCConfig, publicOrigin string, development bool) (*OIDC, error) {
	if cfg.Issuer == "" || cfg.ClientID == "" || cfg.ClientSecret == "" || cfg.Subject == "" {
		return nil, errors.New("OIDC 启用时需要完整的 Issuer、Client ID、Client Secret 和 Subject")
	}
	canonicalOrigin, _, err := NormalizeOrigin(publicOrigin)
	if err != nil {
		return nil, errors.New("OIDC 公开来源无效")
	}
	origin, err := url.Parse(canonicalOrigin)
	if err != nil {
		return nil, errors.New("OIDC 公开来源无效")
	}
	allowLoopbackHTTP := development && oidcLoopbackHost(origin.Hostname())
	if !validOIDCEndpoint(origin, allowLoopbackHTTP) {
		return nil, errors.New("OIDC 需要 HTTPS 公开来源，HTTP 仅用于开发环回测试")
	}
	issuer, err := url.Parse(cfg.Issuer)
	if err != nil || !validOIDCEndpoint(issuer, allowLoopbackHTTP) || issuer.RawQuery != "" || issuer.ForceQuery {
		return nil, errors.New("OIDC Issuer 需要不含查询或片段的 HTTPS URL，HTTP 仅用于开发环回测试")
	}
	if (origin.Scheme == "https" && origin.Port() == "443") || (origin.Scheme == "http" && origin.Port() == "80") {
		host := origin.Hostname()
		if strings.Contains(host, ":") {
			host = "[" + host + "]"
		}
		origin.Host = host
	}
	origin.Path = OIDCCallbackPath
	return &OIDC{
		config: cfg, redirectURL: origin.String(), allowLoopbackHTTP: allowLoopbackHTTP,
		client: &http.Client{
			Timeout:   oidcRequestTimeout,
			Transport: oidcTransport{allowLoopbackHTTP: allowLoopbackHTTP},
			// 防止上游跳转转发授权码或客户端密钥。
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		attempts: make(map[string]*OIDCAttempt),
	}, nil
}

func oidcLoopbackHost(host string) bool {
	return strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback()
}

func validOIDCEndpoint(endpoint *url.URL, allowLoopbackHTTP bool) bool {
	return endpoint != nil && endpoint.Hostname() != "" && endpoint.User == nil && endpoint.Opaque == "" &&
		endpoint.Fragment == "" && (endpoint.Scheme == "https" ||
		(allowLoopbackHTTP && endpoint.Scheme == "http" && oidcLoopbackHost(endpoint.Hostname())))
}

type oidcTransport struct {
	allowLoopbackHTTP bool
}

func (transport oidcTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	if !validOIDCEndpoint(request.URL, transport.allowLoopbackHTTP) {
		return nil, ErrOIDCUnavailable
	}
	response, err := http.DefaultTransport.RoundTrip(request)
	if err != nil {
		return nil, err
	}
	response.Body = http.MaxBytesReader(nil, response.Body, oidcMaxResponseBytes)
	return response, nil
}

// Start 创建新的授权尝试。一个浏览器只保留最近一次发起的尝试。
func (a *OIDC) Start(ctx context.Context, preAuthID, returnTo string, now, preAuthExpires time.Time) (string, error) {
	if preAuthID == "" || !now.Before(preAuthExpires) {
		return "", ErrOIDCInvalid
	}
	ctx = oidc.ClientContext(ctx, a.client)
	provider, err := oidc.NewProvider(ctx, a.config.Issuer)
	if err != nil {
		return "", ErrOIDCUnavailable
	}
	endpoint := provider.Endpoint()
	var metadata struct {
		JWKSURL string `json:"jwks_uri"`
	}
	if err := provider.Claims(&metadata); err != nil {
		return "", ErrOIDCUnavailable
	}
	for _, raw := range []string{endpoint.AuthURL, endpoint.TokenURL, metadata.JWKSURL} {
		parsed, err := url.Parse(raw)
		if err != nil || !validOIDCEndpoint(parsed, a.allowLoopbackHTTP) {
			return "", ErrOIDCUnavailable
		}
	}
	state, stateHash, err := NewToken()
	if err != nil {
		return "", ErrOIDCUnavailable
	}
	nonce, nonceHash, err := NewToken()
	if err != nil {
		return "", ErrOIDCUnavailable
	}
	expires := now.Add(oidcAttemptTTL)
	if preAuthExpires.Before(expires) {
		expires = preAuthExpires
	}
	attempt := &OIDCAttempt{
		ReturnTo: returnTo, stateHash: stateHash, nonceHash: nonceHash, pkce: oauth2.GenerateVerifier(), expiresAt: expires,
		oauth: oauth2.Config{
			ClientID: a.config.ClientID, ClientSecret: a.config.ClientSecret,
			RedirectURL: a.redirectURL, Endpoint: endpoint, Scopes: []string{oidc.ScopeOpenID, "profile"},
		},
		verifier: provider.Verifier(&oidc.Config{ClientID: a.config.ClientID}),
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	for id, stored := range a.attempts {
		if stored.Expired(now) {
			delete(a.attempts, id)
		}
	}
	if _, existing := a.attempts[preAuthID]; !existing && len(a.attempts) >= oidcMaxAttempts {
		return "", ErrOIDCUnavailable
	}
	a.attempts[preAuthID] = attempt
	return attempt.oauth.AuthCodeURL(state, oidc.Nonce(nonce), oauth2.S256ChallengeOption(attempt.pkce)), nil
}

// TakeAttempt 先原子消费 state，再处理授权结果，取消和失败也不能重放。
func (a *OIDC) TakeAttempt(preAuthID, state string, now time.Time) (*OIDCAttempt, bool) {
	if preAuthID == "" || state == "" {
		return nil, false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	attempt := a.attempts[preAuthID]
	if attempt == nil || !TokenMatches(state, attempt.stateHash) {
		return nil, false
	}
	delete(a.attempts, preAuthID)
	return attempt, !attempt.Expired(now)
}

func (attempt *OIDCAttempt) Expired(now time.Time) bool {
	return !now.Before(attempt.expiresAt)
}

// Verify 由 OIDC 库校验签名、期限、Issuer 和 audience，再校验应用绑定的独立条件。
func (a *OIDC) Verify(ctx context.Context, attempt *OIDCAttempt, code string) (OIDCProfile, error) {
	ctx = oidc.ClientContext(ctx, a.client)
	token, err := attempt.oauth.Exchange(ctx, code, oauth2.VerifierOption(attempt.pkce))
	if err != nil {
		return OIDCProfile{}, ErrOIDCInvalid
	}
	rawIDToken, _ := token.Extra("id_token").(string)
	if rawIDToken == "" {
		return OIDCProfile{}, ErrOIDCInvalid
	}
	idToken, err := attempt.verifier.Verify(ctx, rawIDToken)
	if err != nil || idToken.Issuer != a.config.Issuer || idToken.Subject != a.config.Subject ||
		len(idToken.Audience) != 1 || !TokenMatches(idToken.Nonce, attempt.nonceHash) {
		return OIDCProfile{}, ErrOIDCInvalid
	}
	var claims struct {
		AuthorizedParty string `json:"azp"`
	}
	if err := idToken.Claims(&claims); err != nil {
		return OIDCProfile{}, ErrOIDCInvalid
	}
	if claims.AuthorizedParty != "" && claims.AuthorizedParty != a.config.ClientID {
		return OIDCProfile{}, ErrOIDCInvalid
	}
	return a.profile(ctx, idToken), nil
}
