package metadata

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

// ExternalProvider 适配用户自建元数据源。
//
// 契约：GET {baseUrl}/search?title=&author=&isbn= 返回
// `{"results":[{Candidate...}]}`；GET {baseUrl}/isbn/{isbn} 可选。响应字段名与
// Candidate 的 JSON 标签一致；未知字段被忽略，类型不符视为该源失败。
//
// 认证值只在请求头中使用，不写入错误信息、日志或任何响应。
type ExternalProvider struct {
	name         string
	baseURL      string
	authHeader   string
	authValue    string
	allowPrivate bool
	fetcher      *Fetcher
	priority     int
}

// NewExternalProvider 构造外部 provider。
func NewExternalProvider(name, baseURL string, authHeader, authValue *string, allowPrivate bool, client HTTPDoer, priority int) *ExternalProvider {
	provider := &ExternalProvider{
		name:         strings.TrimSpace(name),
		baseURL:      strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		allowPrivate: allowPrivate,
		fetcher:      NewFetcherWithOptions(client, allowPrivate),
		priority:     priority,
	}
	if authHeader != nil {
		provider.authHeader = strings.TrimSpace(*authHeader)
	}
	if authValue != nil {
		provider.authValue = *authValue
	}
	return provider
}

// Name 返回用户配置的名称。
func (p *ExternalProvider) Name() string {
	if p == nil || p.name == "" {
		return "external"
	}
	return p.name
}

// Priority 返回配置顺序。
func (p *ExternalProvider) Priority() int { return p.priority }

type externalSearchResponse struct {
	Results []Candidate `json:"results"`
}

// Search 按契约调用 /search。
func (p *ExternalProvider) Search(ctx context.Context, query Query) ([]Candidate, error) {
	normalized := query.Normalized()
	if normalized.Empty() {
		return nil, ErrNoResult
	}
	values := url.Values{}
	if normalized.Title != "" {
		values.Set("title", normalized.Title)
	}
	if normalized.Author != "" {
		values.Set("author", normalized.Author)
	}
	if normalized.ISBN != "" {
		values.Set("isbn", normalized.ISBN)
	}
	if _, err := ValidateProviderBase(p.baseURL, p.allowPrivate); err != nil {
		return nil, err
	}
	payload, err := p.fetcher.GetJSON(ctx, p.searchURL(values), p.fetchOptions())
	if err != nil {
		return nil, err
	}
	var response externalSearchResponse
	if err := decodeStrictJSON(payload, &response); err != nil {
		return nil, fmt.Errorf("metadata: 外部源响应不是合法 JSON")
	}
	candidates := make([]Candidate, 0, len(response.Results))
	for _, candidate := range response.Results {
		cleaned := candidate.Normalized()
		if cleaned.Empty() {
			continue
		}
		if cleaned.Source == "" {
			cleaned.Source = p.Name()
		}
		candidates = append(candidates, cleaned)
		if len(candidates) >= 20 {
			break
		}
	}
	if len(candidates) == 0 {
		return nil, ErrNoResult
	}
	return candidates, nil
}

// ByISBN 优先 /isbn/{isbn}，失败或空结果时回退 /search。
func (p *ExternalProvider) ByISBN(ctx context.Context, isbn string) (*Candidate, error) {
	normalized := normalizeISBN(isbn)
	if normalized == "" {
		return nil, ErrNoResult
	}
	if _, err := ValidateProviderBase(p.baseURL, p.allowPrivate); err != nil {
		return nil, err
	}
	payload, err := p.fetcher.GetJSON(ctx, p.baseURL+"/isbn/"+url.PathEscape(normalized), p.fetchOptions())
	if err == nil {
		var candidate Candidate
		if decodeErr := decodeStrictJSON(payload, &candidate); decodeErr == nil {
			cleaned := candidate.Normalized()
			if !cleaned.Empty() {
				if cleaned.Source == "" {
					cleaned.Source = p.Name()
				}
				return &cleaned, nil
			}
		}
	}
	candidates, searchErr := p.Search(ctx, Query{ISBN: normalized})
	if searchErr != nil {
		if err != nil {
			return nil, errors.Join(err, searchErr)
		}
		return nil, searchErr
	}
	if len(candidates) == 0 {
		return nil, ErrNoResult
	}
	first := candidates[0]
	return &first, nil
}

func (p *ExternalProvider) searchURL(values url.Values) string {
	return p.baseURL + "/search?" + values.Encode()
}

func (p *ExternalProvider) fetchOptions() FetchOptions {
	options := FetchOptions{AllowPrivate: p.allowPrivate, Timeout: DefaultProviderTimeout}
	if p.authHeader != "" && p.authValue != "" {
		options.Header = http.Header{}
		options.Header.Set(p.authHeader, p.authValue)
	}
	return options
}

// ValidateProviderBase 校验外部源根地址；返回规范化 URL。错误信息不含认证值。
func ValidateProviderBase(rawURL string, allowPrivate bool) (*url.URL, error) {
	parsed, err := validateExternalURL(rawURL, allowPrivate)
	if err != nil {
		return nil, err
	}
	parsed.Path = strings.TrimRight(parsed.Path, "/")
	parsed.RawQuery = ""
	parsed.Fragment = ""
	return parsed, nil
}

// Probe 只检测已保存源的搜索协议。不经候选缓存，不允许调用方提供查询书名。
func (p *ExternalProvider) Probe(ctx context.Context) (int, error) {
	if _, err := ValidateProviderBase(p.baseURL, p.allowPrivate); err != nil {
		return 0, err
	}
	options := p.fetchOptions()
	options.MaxBytes = 1 << 20
	raw, err := p.fetcher.GetJSON(ctx, p.searchURL(url.Values{"title": {"iRead-connection-test"}}), options)
	if err != nil {
		return 0, err
	}
	var reply externalSearchResponse
	if decodeStrictJSON(raw, &reply) != nil || reply.Results == nil {
		return 0, errors.New("元数据响应缺少有效结果数组")
	}
	return len(reply.Results), nil
}
