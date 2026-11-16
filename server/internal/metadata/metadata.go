// Package metadata 实现可选的在线元数据抓取：内置免 key provider、用户自定义
// provider、字段级合并与缓存。
//
// 关键边界：
//   - 抓取只用于补充缺失字段，绝不覆盖用户手动维护的显示书名或已填写字段；
//   - 任何 provider 失败、超时或网络不可用都只作为该 provider 的降级结果，
//     不改变书籍本地元数据、不阻塞索引 ready；
//   - 所有外部请求都受总预算、单请求超时、响应大小上限与 SSRF 校验约束。
package metadata

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"
)

// 抓取预算。每个 provider 单次请求 8s，整轮抓取总预算 15s。
const (
	DefaultProviderTimeout = 8 * time.Second
	DefaultTotalBudget     = 15 * time.Second
	// MaxResponseBytes 是单个外部响应体的硬上限（10 MiB）。
	MaxResponseBytes int64 = 10 << 20
	// MaxCoverBytes 是可下载封面图片的上限（10 MiB）。
	MaxCoverBytes    int64 = 10 << 20
	defaultUserAgent       = "iRead/1.0 (+metadata)"
)

// Query 是一次检索的输入。三者至少一个非空。
type Query struct {
	Title  string
	Author string
	ISBN   string
}

// Normalized 返回去除首尾空白后的规范化查询。
func (q Query) Normalized() Query {
	return Query{
		Title:  strings.TrimSpace(q.Title),
		Author: strings.TrimSpace(q.Author),
		ISBN:   normalizeISBN(q.ISBN),
	}
}

// Empty 表示没有任何可用于检索的字段。
func (q Query) Empty() bool {
	normalized := q.Normalized()
	return normalized.Title == "" && normalized.Author == "" && normalized.ISBN == ""
}

// CacheKey 生成稳定的缓存键；不含密钥，可安全落库。
func (q Query) CacheKey() string {
	normalized := q.Normalized()
	parts := make([]string, 0, 3)
	if normalized.ISBN != "" {
		parts = append(parts, "isbn="+normalized.ISBN)
	}
	if normalized.Title != "" {
		parts = append(parts, "title="+strings.ToLower(normalized.Title))
	}
	if normalized.Author != "" {
		parts = append(parts, "author="+strings.ToLower(normalized.Author))
	}
	return strings.Join(parts, "&")
}

// Candidate 是 provider 返回的单条元数据候选。
type Candidate struct {
	Title       string   `json:"title"`
	Subtitle    string   `json:"subtitle,omitempty"`
	Authors     []string `json:"authors,omitempty"`
	Publisher   string   `json:"publisher,omitempty"`
	PublishedAt string   `json:"publishedAt,omitempty"`
	Language    string   `json:"language,omitempty"`
	Identifier  string   `json:"identifier,omitempty"`
	Series      string   `json:"series,omitempty"`
	SeriesIndex *float64 `json:"seriesIndex,omitempty"`
	CoverURL    string   `json:"coverUrl,omitempty"`
	Source      string   `json:"source,omitempty"`
	Score       float64  `json:"score,omitempty"`
}

// Normalized 清理字段并丢弃空作者。不修改 CoverURL，由下载环节校验。
func (c Candidate) Normalized() Candidate {
	cleaned := c
	cleaned.Title = strings.TrimSpace(c.Title)
	cleaned.Subtitle = strings.TrimSpace(c.Subtitle)
	cleaned.Publisher = strings.TrimSpace(c.Publisher)
	cleaned.PublishedAt = normalizePublishedAt(c.PublishedAt)
	cleaned.Language = strings.TrimSpace(c.Language)
	cleaned.Identifier = strings.TrimSpace(c.Identifier)
	cleaned.Series = strings.TrimSpace(c.Series)
	cleaned.CoverURL = strings.TrimSpace(c.CoverURL)
	cleaned.Source = strings.TrimSpace(c.Source)
	cleaned.Authors = normalizeAuthors(c.Authors)
	return cleaned
}

// Empty 表示候选没有任何可写入的文本字段。
func (c Candidate) Empty() bool {
	return c.Title == "" && c.Subtitle == "" && len(c.Authors) == 0 &&
		c.Publisher == "" && c.PublishedAt == "" && c.Language == "" &&
		c.Identifier == "" && c.Series == "" && c.CoverURL == ""
}

// Provider 是元数据来源的统一接口。实现必须尊重 ctx 的截止时间，并且不得
// 把认证密钥写入错误信息或日志。
type Provider interface {
	Name() string
	Search(ctx context.Context, query Query) ([]Candidate, error)
	ByISBN(ctx context.Context, isbn string) (*Candidate, error)
}

// ProviderError 包装单个 provider 的失败，便于调用方聚合而不泄露内部细节。
type ProviderError struct {
	Provider string
	Op       string
	Err      error
}

func (e *ProviderError) Error() string {
	return fmt.Sprintf("metadata: %s %s 失败", e.Provider, e.Op)
}

func (e *ProviderError) Unwrap() error { return e.Err }

// ErrProviderDisabled 表示 provider 被配置关闭。
var ErrProviderDisabled = errors.New("metadata: provider disabled")

// ErrNoResult 表示 provider 正常响应但没有匹配结果。
var ErrNoResult = errors.New("metadata: no result")

// ErrBlockedURL 表示目标地址被 SSRF 校验拒绝。
var ErrBlockedURL = errors.New("metadata: blocked url")

// HTTPDoer 抽象 HTTP 客户端，便于测试注入。
type HTTPDoer interface {
	Do(*http.Request) (*http.Response, error)
}

// Options 构造 Registry。
type Options struct {
	// Providers 是显式注入的 provider；为空时按 Config 构建内置 provider。
	Providers []Provider
	// HTTPClient 用于外部请求；为空时使用带超时的默认客户端。
	HTTPClient HTTPDoer
	Logger     Logger
	Now        func() time.Time
}

// decodeStrictJSON 解码单个 JSON 值并拒绝尾随内容。provider 响应允许包含
// 未知字段（上游协议会演进），但必须是合法、完整的 JSON 文档。
func decodeStrictJSON(data []byte, destination any) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	if err := decoder.Decode(destination); err != nil {
		return err
	}
	if decoder.More() {
		return errors.New("metadata: JSON 后存在多余内容")
	}
	var trailing json.RawMessage
	if err := decoder.Decode(&trailing); err == nil {
		return errors.New("metadata: JSON 后存在多余内容")
	} else if !errors.Is(err, io.EOF) {
		return errors.New("metadata: JSON 不完整")
	}
	return nil
}

// Logger 是元数据包使用的最小日志接口，避免直接依赖具体日志实现。
type Logger interface {
	Warn(msg string, args ...any)
	Info(msg string, args ...any)
}

// Registry 汇总全部可用 provider 并按优先级检索。
type Registry struct {
	providers []Provider
	client    HTTPDoer
	logger    Logger
	now       func() time.Time
}

// NewRegistry 构造检索注册表。
func NewRegistry(options Options) *Registry {
	client := options.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: DefaultProviderTimeout}
	}
	logger := options.Logger
	if logger == nil {
		logger = discardLogger{}
	}
	now := options.Now
	if now == nil {
		now = time.Now
	}
	providers := append([]Provider(nil), options.Providers...)
	return &Registry{providers: providers, client: client, logger: logger, now: now}
}

// Providers 返回按优先级排序的 provider 名称。
func (r *Registry) Providers() []string {
	if r == nil {
		return []string{}
	}
	names := make([]string, 0, len(r.providers))
	for _, provider := range r.providers {
		names = append(names, provider.Name())
	}
	return names
}

// SearchResult 是一轮检索的聚合结果。
type SearchResult struct {
	Candidates []Candidate
	// Errors 是各 provider 的真实失败；调用方只记录，不阻断本地元数据。
	Errors []error
	// Disabled 为 true 表示没有启用任何 provider。
	Disabled bool
}

// Search 并发调用每个 provider，任一失败不影响其他结果。总预算由调用方
// 通过 ctx 控制；本函数额外施加 DefaultTotalBudget 上限。
func (r *Registry) Search(ctx context.Context, query Query) SearchResult {
	if r == nil || len(r.providers) == 0 {
		return SearchResult{Disabled: true}
	}
	if query.Empty() {
		return SearchResult{}
	}
	normalized := query.Normalized()

	ctx, cancel := context.WithTimeout(ctx, DefaultTotalBudget)
	defer cancel()

	type outcome struct {
		provider   string
		candidates []Candidate
		err        error
	}
	results := make(chan outcome, len(r.providers))
	for _, provider := range r.providers {
		go func(p Provider) {
			searchCtx, searchCancel := context.WithTimeout(ctx, DefaultProviderTimeout)
			defer searchCancel()
			candidates, err := p.Search(searchCtx, normalized)
			if err != nil {
				results <- outcome{provider: p.Name(), err: err}
				return
			}
			results <- outcome{provider: p.Name(), candidates: candidates}
		}(provider)
	}

	collected := make([]Candidate, 0, len(r.providers)*3)
	var errs []error
	for range r.providers {
		select {
		case <-ctx.Done():
			errs = append(errs, fmt.Errorf("metadata: 检索总预算耗尽: %w", ctx.Err()))
			return SearchResult{Candidates: dedupeCandidates(collected), Errors: errs}
		case result := <-results:
			if result.err != nil {
				if !errors.Is(result.err, ErrNoResult) && !errors.Is(result.err, ErrProviderDisabled) {
					errs = append(errs, &ProviderError{Provider: result.provider, Op: "search", Err: result.err})
				}
				continue
			}
			for _, candidate := range result.candidates {
				cleaned := candidate.Normalized()
				if cleaned.Empty() {
					continue
				}
				if cleaned.Source == "" {
					cleaned.Source = result.provider
				}
				if cleaned.Score <= 0 {
					cleaned.Score = scoreCandidate(normalized, cleaned)
				}
				collected = append(collected, cleaned)
			}
		}
	}
	merged := dedupeCandidates(collected)
	sort.SliceStable(merged, func(i, j int) bool {
		return merged[i].Score > merged[j].Score
	})
	return SearchResult{Candidates: merged, Errors: errs}
}

// ByISBN 只对能用 ISBN 直接查询的 provider 生效，返回首个非空候选。
func (r *Registry) ByISBN(ctx context.Context, isbn string) (*Candidate, []error) {
	if r == nil || len(r.providers) == 0 {
		return nil, nil
	}
	normalized := normalizeISBN(isbn)
	if normalized == "" {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, DefaultTotalBudget)
	defer cancel()
	type outcome struct {
		provider  string
		candidate *Candidate
		err       error
	}
	results := make(chan outcome, len(r.providers))
	for _, provider := range r.providers {
		go func(p Provider) {
			lookupCtx, lookupCancel := context.WithTimeout(ctx, DefaultProviderTimeout)
			defer lookupCancel()
			candidate, err := p.ByISBN(lookupCtx, normalized)
			results <- outcome{provider: p.Name(), candidate: candidate, err: err}
		}(provider)
	}
	var errs []error
	for range r.providers {
		select {
		case <-ctx.Done():
			errs = append(errs, fmt.Errorf("metadata: ISBN 查询总预算耗尽: %w", ctx.Err()))
			return nil, errs
		case result := <-results:
			if result.err != nil {
				if !errors.Is(result.err, ErrNoResult) && !errors.Is(result.err, ErrProviderDisabled) {
					errs = append(errs, &ProviderError{Provider: result.provider, Op: "isbn", Err: result.err})
				}
				continue
			}
			if result.candidate == nil {
				continue
			}
			cleaned := result.candidate.Normalized()
			if cleaned.Empty() {
				continue
			}
			if cleaned.Source == "" {
				cleaned.Source = result.provider
			}
			return &cleaned, errs
		}
	}
	return nil, errs
}

// scoreCandidate 用标题/作者/ISBN 的简单相似度给出排序分；不参与正确性判断。
func scoreCandidate(query Query, candidate Candidate) float64 {
	score := 0.0
	if query.ISBN != "" && normalizeISBN(candidate.Identifier) == query.ISBN {
		score += 100
	}
	if query.Title != "" {
		score += 40 * titleSimilarity(query.Title, candidate.Title)
	}
	if query.Author != "" {
		for _, author := range candidate.Authors {
			if strings.Contains(strings.ToLower(author), strings.ToLower(query.Author)) ||
				strings.Contains(strings.ToLower(query.Author), strings.ToLower(author)) {
				score += 30
				break
			}
		}
	}
	if candidate.CoverURL != "" {
		score += 5
	}
	return score
}

func titleSimilarity(first, second string) float64 {
	a := normalizeCompareText(first)
	b := normalizeCompareText(second)
	if a == "" || b == "" {
		return 0
	}
	if a == b {
		return 1
	}
	if strings.Contains(a, b) || strings.Contains(b, a) {
		return 0.8
	}
	// 按字符 bigram 重叠率近似；对中日韩标题同样有效。
	overlap := 0
	aRunes := []rune(a)
	bSet := map[rune]bool{}
	for _, char := range b {
		bSet[char] = true
	}
	for _, char := range aRunes {
		if bSet[char] {
			overlap++
		}
	}
	ratio := float64(overlap) / float64(len(aRunes)+1)
	if ratio > 1 {
		ratio = 1
	}
	return ratio
}

var nonWordPattern = regexp.MustCompile(`[\p{Z}\p{P}\p{S}]+`)

func normalizeCompareText(value string) string {
	return nonWordPattern.ReplaceAllString(strings.ToLower(strings.TrimSpace(value)), "")
}

// dedupeCandidates 以标题+首作者+ISBN 去重，保留分数更高的候选。
func dedupeCandidates(candidates []Candidate) []Candidate {
	seen := make(map[string]int, len(candidates))
	result := make([]Candidate, 0, len(candidates))
	for _, candidate := range candidates {
		key := strings.ToLower(candidate.Title) + "|"
		if len(candidate.Authors) > 0 {
			key += strings.ToLower(candidate.Authors[0])
		}
		key += "|" + normalizeISBN(candidate.Identifier)
		if index, ok := seen[key]; ok {
			if candidate.Score > result[index].Score {
				result[index] = candidate
			}
			continue
		}
		seen[key] = len(result)
		result = append(result, candidate)
	}
	return result
}

func normalizeAuthors(authors []string) []string {
	result := make([]string, 0, len(authors))
	seen := map[string]bool{}
	for _, author := range authors {
		cleaned := strings.TrimSpace(author)
		if cleaned == "" || seen[strings.ToLower(cleaned)] {
			continue
		}
		seen[strings.ToLower(cleaned)] = true
		result = append(result, cleaned)
	}
	return result
}

// normalizeISBN 只保留数字与末尾校验位 X。
func normalizeISBN(value string) string {
	var builder strings.Builder
	for _, char := range strings.ToUpper(strings.TrimSpace(value)) {
		switch {
		case char >= '0' && char <= '9':
			builder.WriteRune(char)
		case char == 'X' && builder.Len() == 9:
			builder.WriteRune(char)
		}
	}
	normalized := builder.String()
	if len(normalized) != 10 && len(normalized) != 13 {
		return ""
	}
	return normalized
}

var publishedAtPattern = regexp.MustCompile(`^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$`)

// normalizePublishedAt 仅接受 YYYY / YYYY-MM / YYYY-MM-DD，其他原样返回，
// 由调用方决定是否写入。
func normalizePublishedAt(value string) string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return ""
	}
	if publishedAtPattern.MatchString(trimmed) {
		return trimmed
	}
	return trimmed
}

type discardLogger struct{}

func (discardLogger) Warn(string, ...any) {}
func (discardLogger) Info(string, ...any) {}
