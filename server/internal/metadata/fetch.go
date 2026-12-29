package metadata

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// FetchOptions 控制一次外部请求的安全边界。零值即最严格配置：禁止私网、
// 禁止跟随到不安全地址、10s 超时、10 MiB 上限。
type FetchOptions struct {
	// AllowPrivate 显式允许私网/回环地址；仅用于用户自建内网元数据源。
	AllowPrivate bool
	// Timeout 覆盖默认请求超时。
	Timeout time.Duration
	// MaxBytes 覆盖默认响应体上限。
	MaxBytes int64
	// Header 是需要附加的请求头（例如外部 provider 的认证头）。
	Header http.Header
}

// Fetcher 执行带 SSRF 与大小限制的外部请求。
//
// allowPrivate 是 Fetcher 级别的显式放宽：生产内置 provider 必须保持 false；
// 仅用户显式允许私网的自建源或测试注入才可开启。
type Fetcher struct {
	client       HTTPDoer
	allowPrivate bool
}

// NewSafeClient 构造带 SSRF 防护的 HTTP 客户端：在真正拨号时再次校验解析
// 出的 IP，堵住“校验后 DNS 重绑定到私网”的窗口。allowPrivate 只应由用户
// 显式授权的内网源使用。
func NewSafeClient(allowPrivate bool, timeout time.Duration) *http.Client {
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	dialer := &net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		host, _, err := net.SplitHostPort(address)
		if err != nil {
			return nil, fmt.Errorf("metadata: 目标地址无效")
		}
		if !allowPrivate && isBlockedHostname(host) {
			return nil, fmt.Errorf("%w: 主机被拒绝", ErrBlockedURL)
		}
		addresses, err := net.DefaultResolver.LookupIPAddr(ctx, host)
		if err != nil || len(addresses) == 0 {
			return nil, fmt.Errorf("metadata: 主机无法解析")
		}
		var lastErr error
		for _, resolved := range addresses {
			if !allowPrivate && isBlockedIP(resolved.IP) {
				lastErr = fmt.Errorf("%w: 目标地址属于保留网段", ErrBlockedURL)
				continue
			}
			connection, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(resolved.IP.String(), portOf(address)))
			if dialErr == nil {
				return connection, nil
			}
			lastErr = dialErr
		}
		if lastErr == nil {
			lastErr = fmt.Errorf("metadata: 无可用目标地址")
		}
		return nil, lastErr
	}
	client := &http.Client{Timeout: timeout, Transport: transport}
	// 私网授权仅适用于显式配置的目标，不能通过代理或重定向传递。
	if allowPrivate {
		transport.Proxy = nil
		client.CheckRedirect = func(*http.Request, []*http.Request) error { return ErrBlockedURL }
	}
	return client
}

func portOf(address string) string {
	if _, port, err := net.SplitHostPort(address); err == nil {
		return port
	}
	return "443"
}

// NewFetcher 构造默认（拒绝私网）的 Fetcher。
func NewFetcher(client HTTPDoer) *Fetcher {
	return NewFetcherWithOptions(client, false)
}

// NewFetcherWithOptions 构造可显式允许私网的 Fetcher。
func NewFetcherWithOptions(client HTTPDoer, allowPrivate bool) *Fetcher {
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	return &Fetcher{client: client, allowPrivate: allowPrivate}
}

// GetJSON 读取受大小限制的 GET 响应体；调用方负责严格 JSON 解析。
// 状态码非 2xx 返回错误，错误信息只包含状态码，不包含响应正文。
func (f *Fetcher) GetJSON(ctx context.Context, rawURL string, options FetchOptions) ([]byte, error) {
	return f.fetch(ctx, rawURL, options, "application/json")
}

// GetImage 读取受大小限制的图片响应体。
func (f *Fetcher) GetImage(ctx context.Context, rawURL string, options FetchOptions) ([]byte, error) {
	return f.fetch(ctx, rawURL, options, "image/*")
}

func (f *Fetcher) fetch(ctx context.Context, rawURL string, options FetchOptions, accept string) ([]byte, error) {
	allowPrivate := options.AllowPrivate || (f != nil && f.allowPrivate)
	parsed, err := validateExternalURL(rawURL, allowPrivate)
	if err != nil {
		return nil, err
	}
	timeout := options.Timeout
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	maxBytes := options.MaxBytes
	if maxBytes <= 0 {
		maxBytes = MaxResponseBytes
	}
	requestCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	request, err := http.NewRequestWithContext(requestCtx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return nil, fmt.Errorf("metadata: 构造请求失败: %w", err)
	}
	for key, values := range options.Header {
		for _, value := range values {
			request.Header.Add(key, value)
		}
	}
	request.Header.Set("Accept", accept)
	request.Header.Set("User-Agent", defaultUserAgent)

	response, err := f.client.Do(request)
	if err != nil {
		return nil, fmt.Errorf("metadata: 请求失败: %w", err)
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode < 200 || response.StatusCode > 299 {
		return nil, fmt.Errorf("metadata: 上游返回 HTTP %d", response.StatusCode)
	}
	if response.ContentLength > maxBytes {
		return nil, fmt.Errorf("metadata: 响应体超过上限")
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, maxBytes+1))
	if err != nil {
		return nil, fmt.Errorf("metadata: 读取响应失败: %w", err)
	}
	if int64(len(body)) > maxBytes {
		return nil, fmt.Errorf("metadata: 响应体超过上限")
	}
	return body, nil
}

// validateExternalURL 校验 scheme、host 与解析后的全部 IP。返回规范化 URL。
// 只接受 http/https，拒绝用户信息、回环、私网、链路本地与云元数据地址。
func validateExternalURL(rawURL string, allowPrivate bool) (*url.URL, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return nil, fmt.Errorf("%w: 空地址", ErrBlockedURL)
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return nil, fmt.Errorf("%w: 地址无效", ErrBlockedURL)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return nil, fmt.Errorf("%w: 仅支持 http/https", ErrBlockedURL)
	}
	if parsed.User != nil {
		return nil, fmt.Errorf("%w: 不允许用户信息", ErrBlockedURL)
	}
	host := parsed.Hostname()
	if host == "" {
		return nil, fmt.Errorf("%w: 缺少主机", ErrBlockedURL)
	}
	if !allowPrivate && isBlockedHostname(host) {
		return nil, fmt.Errorf("%w: 主机被拒绝", ErrBlockedURL)
	}

	// Host 可能是域名或 IP 字面量；逐一校验解析结果，防止 DNS 重绑定到私网。
	// DNS 解析同样受短超时约束，避免慢解析吃掉整个抓取预算。
	lookupCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	addresses, err := net.DefaultResolver.LookupIPAddr(lookupCtx, host)
	if err != nil || len(addresses) == 0 {
		if !allowPrivate {
			// 无法解析时按拒绝处理：抓取失败会降级为本地元数据，不会误连内网。
			return nil, fmt.Errorf("%w: 主机无法解析", ErrBlockedURL)
		}
		return parsed, nil
	}
	for _, address := range addresses {
		if !allowPrivate && isBlockedIP(address.IP) {
			return nil, fmt.Errorf("%w: 目标地址属于保留网段", ErrBlockedURL)
		}
	}
	return parsed, nil
}

// isBlockedHostname 拒绝明确的本地名称；其余由 IP 校验兜底。
func isBlockedHostname(host string) bool {
	lower := strings.ToLower(strings.TrimSuffix(host, "."))
	switch lower {
	case "localhost", "localhost.localdomain", "metadata", "metadata.google.internal",
		"metadata.google.com", "instance-data", "instance-data.ec2.internal":
		return true
	}
	return strings.HasSuffix(lower, ".localhost") || strings.HasSuffix(lower, ".internal")
}

// isBlockedIP 判定回环、私网、链路本地、云元数据与其他保留网段。
func isBlockedIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsUnspecified() ||
		ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsInterfaceLocalMulticast() || ip.IsMulticast() {
		return true
	}
	if ip4 := ip.To4(); ip4 != nil {
		// 169.254.169.254 属于链路本地，已由 IsLinkLocalUnicast 覆盖；
		// 这里额外拒绝 0.0.0.0/8、100.64.0.0/10（CGNAT）与 192.0.0.0/24。
		switch {
		case ip4[0] == 0:
			return true
		case ip4[0] == 100 && ip4[1] >= 64 && ip4[1] <= 127:
			return true
		case ip4[0] == 192 && ip4[1] == 0 && ip4[2] == 0:
			return true
		}
	}
	if ip6 := ip.To16(); ip6 != nil && ip.To4() == nil {
		// IPv6 唯一本地地址 fc00::/7 已被 IsPrivate 覆盖；额外拒绝 2001:db8::/32。
		if ip6[0] == 0x20 && ip6[1] == 0x01 && ip6[2] == 0x0d && ip6[3] == 0xb8 {
			return true
		}
	}
	return false
}

// CheckURL 暴露给外部 provider 配置校验使用。
func CheckURL(rawURL string, allowPrivate bool) error {
	_, err := validateExternalURL(rawURL, allowPrivate)
	return err
}

// IsBlockedURLError 判断错误是否来自 SSRF 校验。
func IsBlockedURLError(err error) bool {
	return errors.Is(err, ErrBlockedURL)
}
