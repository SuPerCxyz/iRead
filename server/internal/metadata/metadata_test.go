package metadata

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestValidateExternalURLBlocksSSRF(t *testing.T) {
	blocked := []string{
		"http://localhost/admin",
		"http://127.0.0.1:8080/secret",
		"http://[::1]/",
		"http://169.254.169.254/latest/meta-data/",
		"http://10.0.0.5/",
		"http://192.168.1.10/",
		"http://172.16.0.1/",
		"http://100.64.0.1/",
		"http://metadata.google.internal/",
		"file:///etc/passwd",
		"gopher://example.com/",
		"http://user:pass@example.com/",
		"http://0.0.0.0:8080/",
	}
	for _, raw := range blocked {
		if _, err := validateExternalURL(raw, false); !errors.Is(err, ErrBlockedURL) {
			t.Fatalf("%q 应被 SSRF 校验拒绝，得到 %v", raw, err)
		}
	}
}

func TestValidateExternalURLAllowsPrivateWhenExplicit(t *testing.T) {
	if _, err := validateExternalURL("http://127.0.0.1:9000/metadata", true); err != nil {
		t.Fatalf("显式 allowPrivate 时应允许回环地址: %v", err)
	}
	if _, err := validateExternalURL("http://localhost:9000/metadata", true); err != nil {
		t.Fatalf("显式 allowPrivate 时应允许 localhost: %v", err)
	}
	// 即使允许私网，也仍拒绝非 http/https。
	if _, err := validateExternalURL("file:///etc/passwd", true); err == nil {
		t.Fatal("allowPrivate 不应放宽 scheme 限制")
	}
}

func TestIsBlockedIPReservedRanges(t *testing.T) {
	tests := []struct {
		ip      string
		blocked bool
	}{
		{"127.0.0.1", true},
		{"169.254.169.254", true},
		{"10.1.2.3", true},
		{"192.168.0.1", true},
		{"172.20.1.1", true},
		{"100.100.1.1", true},
		{"192.0.0.10", true},
		{"2001:db8::1", true},
		{"::1", true},
		{"8.8.8.8", false},
		{"1.1.1.1", false},
		{"2001:4860:4860::8888", false},
	}
	for _, test := range tests {
		ip := net.ParseIP(test.ip)
		if ip == nil {
			t.Fatalf("无法解析 IP %s", test.ip)
		}
		if got := isBlockedIP(ip); got != test.blocked {
			t.Fatalf("isBlockedIP(%s) = %v，期望 %v", test.ip, got, test.blocked)
		}
	}
}

func TestFetcherRejectsOversizedResponse(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(strings.Repeat("x", 4096)))
	}))
	defer server.Close()
	fetcher := NewFetcherWithOptions(server.Client(), true)
	_, err := fetcher.GetJSON(context.Background(), server.URL+"/big", FetchOptions{AllowPrivate: true, MaxBytes: 1024})
	if err == nil {
		t.Fatal("超过上限的响应应失败")
	}
}

func TestGoogleBooksProviderParsesResponse(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("q") == "" {
			t.Errorf("缺少 q 参数")
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"items": []any{map[string]any{
				"volumeInfo": map[string]any{
					"title":         "Clean Code",
					"subtitle":      "A Handbook",
					"authors":       []string{"Robert C. Martin"},
					"publisher":     "Prentice Hall",
					"publishedDate": "2008-08-01",
					"language":      "en",
					"industryIdentifiers": []any{
						map[string]any{"type": "ISBN_13", "identifier": "9780132350884"},
					},
					"imageLinks": map[string]any{"thumbnail": "http://books.google.com/cover.jpg"},
				},
			}},
		})
	}))
	defer server.Close()

	provider := NewGoogleBooksProvider(server.URL, "", NewFetcherWithOptions(server.Client(), true), 0)
	candidates, err := provider.Search(context.Background(), Query{Title: "Clean Code"})
	if err != nil {
		t.Fatal(err)
	}
	if len(candidates) != 1 {
		t.Fatalf("候选数量 = %d", len(candidates))
	}
	candidate := candidates[0]
	if candidate.Title != "Clean Code" || candidate.Publisher != "Prentice Hall" ||
		candidate.Identifier != "9780132350884" || candidate.Source != "google" {
		t.Fatalf("候选 = %+v", candidate)
	}
	if !strings.HasPrefix(candidate.CoverURL, "https://") {
		t.Fatalf("封面 URL 应升级为 https: %s", candidate.CoverURL)
	}
}

func TestGoogleBooksProviderRateLimitDegrades(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	defer server.Close()
	provider := NewGoogleBooksProvider(server.URL, "secret-key", NewFetcherWithOptions(server.Client(), true), 0)
	_, err := provider.Search(context.Background(), Query{Title: "x"})
	if err == nil {
		t.Fatal("429 应返回错误")
	}
	if strings.Contains(err.Error(), "secret-key") {
		t.Fatal("错误信息不得包含 API key")
	}
}

func TestOpenLibraryProviderParsesSearchAndEdition(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/search.json", func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{
			"docs": []any{map[string]any{
				"title":              "The Go Programming Language",
				"author_name":        []string{"Alan A. A. Donovan", "Brian W. Kernighan"},
				"publisher":          []string{"Addison-Wesley"},
				"first_publish_year": 2015,
				"isbn":               []string{"9780134190440"},
				"cover_i":            12345,
			}},
		})
	})
	mux.HandleFunc("/isbn/9780134190440.json", func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{
			"title":        "The Go Programming Language",
			"publishers":   []string{"Addison-Wesley Professional"},
			"publish_date": "2015-11-16",
			"isbn_13":      []string{"9780134190440"},
			"covers":       []int64{12345},
		})
	})
	server := httptest.NewServer(mux)
	defer server.Close()

	provider := NewOpenLibraryProvider(server.URL, NewFetcherWithOptions(server.Client(), true), 0)
	candidates, err := provider.Search(context.Background(), Query{Title: "The Go Programming Language"})
	if err != nil {
		t.Fatal(err)
	}
	if len(candidates) != 1 || candidates[0].PublishedAt != "2015" {
		t.Fatalf("search 候选 = %+v", candidates)
	}
	if !strings.Contains(candidates[0].CoverURL, "12345") {
		t.Fatalf("封面 URL = %q", candidates[0].CoverURL)
	}

	byISBN, err := provider.ByISBN(context.Background(), "978-0-13-419044-0")
	if err != nil {
		t.Fatal(err)
	}
	if byISBN.Publisher != "Addison-Wesley Professional" || byISBN.PublishedAt != "2015-11-16" {
		t.Fatalf("edition = %+v", byISBN)
	}
}

func TestExternalProviderContract(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Api-Key") != "test-key" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if r.URL.Path != "/search" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if r.URL.Query().Get("title") != "Dune" {
			t.Errorf("title = %q", r.URL.Query().Get("title"))
		}
		json.NewEncoder(w).Encode(map[string]any{
			"results": []any{map[string]any{
				"title":     "Dune",
				"authors":   []string{"Frank Herbert"},
				"publisher": "Chilton",
				"coverUrl":  "https://example.com/dune.jpg",
			}},
		})
	}))
	defer server.Close()

	header := "X-Api-Key"
	value := "test-key"
	provider := NewExternalProvider("custom", server.URL, &header, &value, true, server.Client(), 0)
	candidates, err := provider.Search(context.Background(), Query{Title: "Dune"})
	if err != nil {
		t.Fatal(err)
	}
	if len(candidates) != 1 || candidates[0].Source != "custom" {
		t.Fatalf("候选 = %+v", candidates)
	}
}

func TestExternalProviderRejectsPrivateURLByDefault(t *testing.T) {
	header := "Authorization"
	value := "Bearer secret"
	provider := NewExternalProvider("bad", "http://127.0.0.1:9000", &header, &value, false, nil, 0)
	_, err := provider.Search(context.Background(), Query{Title: "x"})
	if !errors.Is(err, ErrBlockedURL) {
		t.Fatalf("默认应拒绝私网，得到 %v", err)
	}
}

func TestRegistryAggregatesPartialFailures(t *testing.T) {
	good := &stubProvider{name: "good", candidates: []Candidate{{Title: "Book", Authors: []string{"A"}}}}
	bad := &stubProvider{name: "bad", err: errors.New("boom")}
	registry := NewRegistry(Options{Providers: []Provider{bad, good}})
	result := registry.Search(context.Background(), Query{Title: "Book"})
	if len(result.Candidates) != 1 {
		t.Fatalf("候选 = %+v", result.Candidates)
	}
	if len(result.Errors) != 1 {
		t.Fatalf("错误数量 = %d", len(result.Errors))
	}
	var providerErr *ProviderError
	if !errors.As(result.Errors[0], &providerErr) || providerErr.Provider != "bad" {
		t.Fatalf("错误 = %v", result.Errors[0])
	}
}

func TestRegistryTimeoutDoesNotBlockOthers(t *testing.T) {
	slow := &stubProvider{name: "slow", delay: 2 * time.Second, candidates: []Candidate{{Title: "Slow"}}}
	fast := &stubProvider{name: "fast", candidates: []Candidate{{Title: "Fast"}}}
	registry := NewRegistry(Options{Providers: []Provider{slow, fast}})
	started := time.Now()
	result := registry.Search(context.Background(), Query{Title: "x"})
	elapsed := time.Since(started)
	if len(result.Candidates) == 0 {
		t.Fatal("快速 provider 的结果不应被慢 provider 阻塞")
	}
	if elapsed > DefaultTotalBudget+time.Second {
		t.Fatalf("检索耗时 %s 超过总预算", elapsed)
	}
}

func TestNormalizeISBNAndCacheKey(t *testing.T) {
	if normalizeISBN("978-0-13-419044-0") != "9780134190440" {
		t.Fatalf("ISBN 规范化失败")
	}
	if normalizeISBN("0-306-40615-2") != "0306406152" {
		t.Fatalf("ISBN-10 规范化失败")
	}
	if normalizeISBN("123") != "" {
		t.Fatal("非法 ISBN 应返回空")
	}
	key := Query{Title: "Dune", Author: "Frank"}.CacheKey()
	if key != "title=dune&author=frank" {
		t.Fatalf("cache key = %q", key)
	}
	if strings.Contains(key, "secret") {
		t.Fatal("缓存键不应包含敏感值")
	}
}

func TestCandidateNormalizationDropsEmptyAuthors(t *testing.T) {
	candidate := Candidate{Title: "  X  ", Authors: []string{" ", "A", "a", "B"}}
	cleaned := candidate.Normalized()
	if cleaned.Title != "X" || len(cleaned.Authors) != 2 {
		t.Fatalf("normalized = %+v", cleaned)
	}
}

type stubProvider struct {
	name       string
	candidates []Candidate
	err        error
	delay      time.Duration
}

func (p *stubProvider) Name() string { return p.name }

func (p *stubProvider) Search(ctx context.Context, query Query) ([]Candidate, error) {
	if p.delay > 0 {
		select {
		case <-time.After(p.delay):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	if p.err != nil {
		return nil, p.err
	}
	return append([]Candidate(nil), p.candidates...), nil
}

func (p *stubProvider) ByISBN(ctx context.Context, isbn string) (*Candidate, error) {
	candidates, err := p.Search(ctx, Query{ISBN: isbn})
	if err != nil || len(candidates) == 0 {
		return nil, err
	}
	first := candidates[0]
	return &first, nil
}

func TestDoubanProviderParsesWhitelistedFieldsOnly(t *testing.T) {
	page := `<html><head><title>测试</title></head><body>
<span property="v:itemreviewed">三体</span>
<a class="nbg" href="https://img.example.com/santi.jpg" onclick="alert(1)"></a>
<span class="pl"> 作者</span>: 刘慈欣 / 译者 / 绘者<br>
<span class="pl">出版社:</span> 重庆出版社<br>
<span class="pl">出版年:</span> 2008-1<br>
<script>alert("xss")</script>
</body></html>`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/isbn/9787536692930/" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write([]byte(page))
	}))
	defer server.Close()

	provider := NewDoubanProvider(server.URL, NewFetcherWithOptions(server.Client(), true), 0)
	candidate, err := provider.ByISBN(context.Background(), "978-7-5366-9293-0")
	if err != nil {
		t.Fatal(err)
	}
	if candidate.Title != "三体" || candidate.Publisher != "重庆出版社" ||
		candidate.PublishedAt != "2008-1" || candidate.Identifier != "9787536692930" {
		t.Fatalf("candidate = %+v", candidate)
	}
	if len(candidate.Authors) != 1 || candidate.Authors[0] != "刘慈欣" {
		t.Fatalf("authors 应只保留真实作者: %v", candidate.Authors)
	}
	if strings.Contains(candidate.CoverURL, "onclick") || strings.Contains(candidate.CoverURL, "alert") {
		t.Fatalf("封面 URL 不应包含属性或脚本: %q", candidate.CoverURL)
	}
	// 标题搜索不支持，直接返回无结果而不是抓取任意 HTML。
	if _, err := provider.Search(context.Background(), Query{Title: "三体"}); !errors.Is(err, ErrNoResult) {
		t.Fatalf("标题检索应返回 ErrNoResult，得到 %v", err)
	}
}

func TestNewSafeClientBlocksPrivateDialAndAllowsPublicShape(t *testing.T) {
	// 起一个回环服务；默认客户端必须拒绝拨号到它。
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("ok"))
	}))
	defer server.Close()

	safe := NewSafeClient(false, 2*time.Second)
	if response, err := safe.Get(server.URL); err == nil {
		response.Body.Close()
		t.Fatal("默认客户端不应连接到回环地址")
	} else if !errors.Is(err, ErrBlockedURL) && !strings.Contains(err.Error(), "保留网段") {
		t.Logf("拨号被拒绝（实现层错误）: %v", err)
	}

	allowed := NewSafeClient(true, 2*time.Second)
	response, err := allowed.Get(server.URL)
	if err != nil {
		t.Fatalf("显式允许私网时应可连接: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", response.StatusCode)
	}
}

func TestDecodeStrictJSONRejectsTrailingContent(t *testing.T) {
	var destination map[string]any
	if err := decodeStrictJSON([]byte(`{"a":1}`), &destination); err != nil {
		t.Fatalf("合法 JSON 应通过: %v", err)
	}
	if err := decodeStrictJSON([]byte(`{"a":1}{"b":2}`), &destination); err == nil {
		t.Fatal("尾随 JSON 应被拒绝")
	}
	if err := decodeStrictJSON([]byte(`{"a":`), &destination); err == nil {
		t.Fatal("不完整 JSON 应被拒绝")
	}
	if err := decodeStrictJSON([]byte(`<html></html>`), &destination); err == nil {
		t.Fatal("HTML 不应被当作 JSON")
	}
}

func TestProviderRejectsTrailingGarbage(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"results":[{"title":"X"}]}<html>oops</html>`))
	}))
	defer server.Close()
	header, value := "", ""
	provider := NewExternalProvider("strict", server.URL, &header, &value, true, server.Client(), 0)
	if _, err := provider.Search(context.Background(), Query{Title: "X"}); err == nil {
		t.Fatal("尾随 HTML 的响应应被拒绝")
	}
}
