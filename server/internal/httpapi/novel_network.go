package httpapi

import (
	"context"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"time"

	"iread/server/internal/novelsource"
	"iread/server/internal/store"
)

// 七站共享连接池，不使用系统代理、Cookie、跳转或浏览器认证状态。
type novelNetwork struct {
	mu       sync.Mutex
	client   *http.Client
	windows  map[string]novelWindow
	inflight int
}

type novelWindow struct {
	start    time.Time
	requests int
}

var (
	errNovelBusy        = errors.New("novel rate limit")
	errNovelUnavailable = errors.New("novel unavailable")
	errNovelIncomplete  = errors.New("novel incomplete")
	errNovelManual      = errors.New("novel manual")
	errNovelDisabled    = errors.New("novel disabled")
	errNovelUncached    = errors.New("novel uncached")
)
var novelReserved = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("100.64.0.0/10"), netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"), netip.MustParsePrefix("198.18.0.0/15"), netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"), netip.MustParsePrefix("240.0.0.0/4"), netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("2001::/23"), netip.MustParsePrefix("2002::/16"), netip.MustParsePrefix("3fff::/20"),
}

func publicNovelIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.Zone() != "" {
		return false
	}
	if ip.Is6() && !netip.MustParsePrefix("2000::/3").Contains(ip) {
		return false
	}
	for _, block := range novelReserved {
		if block.Contains(ip) {
			return false
		}
	}
	return true
}

func dialNovel(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil || port != "443" {
		return nil, errNovelUnavailable
	}
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil || len(ips) == 0 {
		return nil, errNovelUnavailable
	}
	// 任一非公网记录即拒绝，拨号始终复用核验后的字面地址，TLS 仍校验原主机。
	for _, ip := range ips {
		if !publicNovelIP(ip) {
			return nil, errNovelUnavailable
		}
	}
	d := net.Dialer{Timeout: 4 * time.Second}
	for _, ip := range ips {
		if conn, err := d.DialContext(ctx, network, net.JoinHostPort(ip.String(), port)); err == nil {
			return conn, nil
		}
	}
	return nil, errNovelUnavailable
}

func (n *novelNetwork) acquire(site string) (*http.Client, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.windows == nil {
		n.windows = map[string]novelWindow{}
	}
	b := n.windows[site]
	if time.Since(b.start) >= time.Minute {
		b = novelWindow{start: time.Now()}
	}
	if n.inflight >= 4 || b.requests >= 40 {
		return nil, errNovelBusy
	}
	b.requests++
	n.windows[site] = b
	n.inflight++
	if n.client == nil {
		n.client = &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
			Transport: &http.Transport{DialContext: dialNovel, MaxConnsPerHost: 2, IdleConnTimeout: 30 * time.Second, MaxResponseHeaderBytes: 64 << 10, TLSHandshakeTimeout: 5 * time.Second, ResponseHeaderTimeout: 8 * time.Second}}
	}
	return n.client, nil
}

func (n *novelNetwork) release() { n.mu.Lock(); n.inflight--; n.mu.Unlock() }

func (s *Server) fetchNovel(ctx context.Context, site, raw string) ([]byte, string, error) {
	expected, canonical, err := novelsource.Normalize(raw)
	if err != nil || expected != site || canonical != raw {
		return nil, "", novelsource.ErrInvalid
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host != u.Hostname() || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, "", novelsource.ErrInvalid
	}
	offline, err := s.store.ContentPrivacy(ctx, "")
	if err != nil {
		return nil, "", err
	}
	if offline {
		return nil, "", store.ErrNovelOffline
	}
	enabled, err := s.store.NovelEnabled(ctx, site)
	if err != nil {
		return nil, "", err
	}
	if !enabled {
		return nil, "", errNovelDisabled
	}
	client, err := s.novelNet.acquire(site)
	if err != nil {
		return nil, "", err
	}
	defer s.novelNet.release()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	if err != nil {
		return nil, "", novelsource.ErrInvalid
	}
	req.Header.Set("User-Agent", "iRead/1.0 (public reader)")
	req.Header.Set("Accept", "text/html,application/xhtml+xml")
	resp, err := client.Do(req)
	if err != nil {
		return nil, "", errNovelUnavailable
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case 401, 402, 451:
		return nil, "", novelsource.ErrRestricted
	case 403, 429, 503:
		return nil, "", novelsource.ErrVerification
	case 200:
	default:
		return nil, "", errNovelUnavailable
	}
	content := resp.Header.Get("Content-Type")
	media, _, _ := mime.ParseMediaType(content)
	if media != "text/html" && media != "application/xhtml+xml" && media != "text/plain" {
		return nil, "", errNovelUnavailable
	}
	const maxBody = 4 << 20
	if resp.ContentLength > maxBody {
		return nil, "", errNovelIncomplete
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBody+1))
	if err != nil || len(body) == 0 {
		return nil, "", errNovelUnavailable
	}
	if len(body) > maxBody {
		return nil, "", errNovelIncomplete
	}
	return body, content, nil
}

func (s *Server) novelText(ctx context.Context, site, book, raw string) (string, error) {
	var text strings.Builder
	seen := map[string]bool{}
	for raw != "" {
		if len(seen) >= 6 || seen[raw] || !novelsource.SameBook(site, book, raw) {
			return "", errNovelIncomplete
		}
		seen[raw] = true
		body, ct, err := s.fetchNovel(ctx, site, raw)
		if err != nil {
			return "", err
		}
		page, err := novelsource.ParseChapter(site, raw, body, ct)
		if errors.Is(err, novelsource.ErrInvalid) {
			return "", errNovelIncomplete
		}
		if err != nil {
			return "", err
		}
		part := strings.TrimSpace(page.Text)
		if part == "" || text.Len()+len(part)+1 > 1<<20 {
			return "", errNovelIncomplete
		}
		if text.Len() > 0 {
			text.WriteString("\n")
		}
		text.WriteString(part)
		raw = page.NextURL
	}
	return text.String(), nil
}
