package metadata

import (
	"context"
	"fmt"
	"html"
	"net/url"
	"regexp"
	"strings"
)

// DoubanProvider 解析豆瓣图书 ISBN 页面。默认关闭：页面结构不稳定且有反爬，
// 仅当 IREAD_DOUBAN_ENABLED=1 时启用。只提取白名单字段，原始 HTML 不入库。
type DoubanProvider struct {
	baseURL  string
	fetcher  *Fetcher
	priority int
}

// NewDoubanProvider 构造豆瓣 provider。
func NewDoubanProvider(baseURL string, fetcher *Fetcher, priority int) *DoubanProvider {
	if strings.TrimSpace(baseURL) == "" {
		baseURL = "https://book.douban.com"
	}
	return &DoubanProvider{baseURL: strings.TrimRight(baseURL, "/"), fetcher: fetcher, priority: priority}
}

// Name 返回稳定 provider 标识。
func (p *DoubanProvider) Name() string { return "douban" }

// Priority 返回配置顺序。
func (p *DoubanProvider) Priority() int { return p.priority }

// Search 只支持 ISBN 查询；标题检索需要页面搜索且更易触发反爬，直接返回无结果。
func (p *DoubanProvider) Search(ctx context.Context, query Query) ([]Candidate, error) {
	normalized := query.Normalized()
	if normalized.ISBN == "" {
		return nil, ErrNoResult
	}
	candidate, err := p.ByISBN(ctx, normalized.ISBN)
	if err != nil {
		return nil, err
	}
	return []Candidate{*candidate}, nil
}

// ByISBN 请求 /isbn/{isbn}/ 并解析标题、作者、出版社、日期与封面。
func (p *DoubanProvider) ByISBN(ctx context.Context, isbn string) (*Candidate, error) {
	normalized := normalizeISBN(isbn)
	if normalized == "" {
		return nil, ErrNoResult
	}
	payload, err := p.fetcher.GetJSON(ctx, p.baseURL+"/isbn/"+url.PathEscape(normalized)+"/",
		FetchOptions{Header: map[string][]string{"Accept": {"text/html"}}})
	if err != nil {
		return nil, err
	}
	candidate, err := parseDoubanHTML(string(payload))
	if err != nil {
		return nil, err
	}
	if candidate.Empty() {
		return nil, ErrNoResult
	}
	candidate.Identifier = normalized
	candidate.Source = "douban"
	cleaned := candidate.Normalized()
	return &cleaned, nil
}

var (
	doubanTitlePattern    = regexp.MustCompile(`(?s)<span[^>]*property="v:itemreviewed"[^>]*>(.*?)</span>`)
	doubanCoverPattern    = regexp.MustCompile(`(?s)<a[^>]*class="nbg"[^>]*href="([^"]+)"`)
	doubanAuthorPattern   = regexp.MustCompile(`(?s)<span[^>]*class="pl"[^>]*>\s*作者\s*</span>:(.*?)<br`)
	doubanPressPattern    = regexp.MustCompile(`(?s)<span[^>]*class="pl"[^>]*>\s*出版社:\s*</span>(.*?)<br`)
	doubanDatePattern     = regexp.MustCompile(`(?s)<span[^>]*class="pl"[^>]*>\s*出版年:\s*</span>(.*?)<br`)
	doubanTagPattern      = regexp.MustCompile(`<[^>]+>`)
	doubanAuthorSplit     = regexp.MustCompile(`[/、,，]`)
	doubanDoubanImageHost = "doubanio.com"
)

func parseDoubanHTML(payload string) (Candidate, error) {
	if !strings.Contains(payload, "v:itemreviewed") && !strings.Contains(payload, "出版社") {
		return Candidate{}, fmt.Errorf("metadata: 豆瓣响应不是图书页面")
	}
	candidate := Candidate{}
	if match := doubanTitlePattern.FindStringSubmatch(payload); len(match) > 1 {
		candidate.Title = cleanDoubanText(match[1])
	}
	if match := doubanCoverPattern.FindStringSubmatch(payload); len(match) > 1 {
		candidate.CoverURL = strings.TrimSpace(html.UnescapeString(match[1]))
	}
	if match := doubanPressPattern.FindStringSubmatch(payload); len(match) > 1 {
		candidate.Publisher = cleanDoubanText(match[1])
	}
	if match := doubanDatePattern.FindStringSubmatch(payload); len(match) > 1 {
		candidate.PublishedAt = cleanDoubanText(match[1])
	}
	if match := doubanAuthorPattern.FindStringSubmatch(payload); len(match) > 1 {
		raw := cleanDoubanText(match[1])
		for _, part := range doubanAuthorSplit.Split(raw, -1) {
			trimmed := strings.TrimSpace(part)
			if trimmed == "" || strings.Contains(trimmed, "译者") || strings.Contains(trimmed, "绘") {
				continue
			}
			candidate.Authors = append(candidate.Authors, trimmed)
		}
	}
	return candidate, nil
}

func cleanDoubanText(value string) string {
	withoutTags := doubanTagPattern.ReplaceAllString(value, "")
	unescaped := html.UnescapeString(withoutTags)
	return strings.Join(strings.Fields(unescaped), " ")
}
