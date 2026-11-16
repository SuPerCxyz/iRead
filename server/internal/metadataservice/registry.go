package metadataservice

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/url"
	"strconv"
	"strings"
	"time"

	"iread/server/internal/covers"
	"iread/server/internal/metadata"
	"iread/server/internal/store"
)

// queryForSnapshot 选择最可靠的检索键：ISBN 优先，其次标题 + 作者。
func (s *Service) queryForSnapshot(snapshot store.MetadataSnapshot) metadata.Query {
	query := metadata.Query{}
	if snapshot.Identifier != nil {
		query.ISBN = strings.TrimSpace(*snapshot.Identifier)
	}
	if snapshot.Title != nil {
		query.Title = strings.TrimSpace(*snapshot.Title)
	}
	if query.Title == "" && !snapshot.DisplayTitleUserSet {
		// 未抓到正式书名时，显示书名本身就是清洗后的文件名主体。
		query.Title = strings.TrimSpace(snapshot.DisplayTitle)
	}
	if len(snapshot.Authors) > 0 {
		query.Author = strings.TrimSpace(snapshot.Authors[0])
	}
	return query.Normalized()
}

// buildRegistry 合并内置与启用中的外部 provider，并注入缓存读写。
func (s *Service) buildRegistry(ctx context.Context) *metadata.Registry {
	providers := make([]metadata.Provider, 0, len(s.builtin)+4)
	providers = append(providers, s.builtin...)
	records, err := s.store.ListMetadataProviders(ctx, true)
	if err != nil {
		// 外部 provider 读取失败只记录；内置源仍可工作。
		s.logger.Warn("读取外部元数据源失败，本次只使用内置源", "error", err)
	} else {
		for index, record := range records {
			client := metadata.NewSafeClient(record.AllowPrivate, metadata.DefaultProviderTimeout)
			external := metadata.NewExternalProvider(
				record.Name,
				record.BaseURL,
				record.AuthHeader,
				record.AuthValue,
				record.AllowPrivate,
				client,
				len(s.builtin)+index,
			)
			providers = append(providers, external)
		}
	}
	// 缓存层：命中则跳过网络；未命中时执行真实检索并按 provider 落库。
	cached := make([]metadata.Provider, 0, len(providers))
	for _, provider := range providers {
		cached = append(cached, &cachedProvider{provider: provider, service: s})
	}
	registry := metadata.NewRegistry(metadata.Options{
		Providers: cached,
		Logger:    slogAdapter{logger: s.logger},
		Now:       s.now,
	})
	return registry
}

// search 执行检索；缓存与单源失败都在这一层处理。
func (s *Service) search(ctx context.Context, query metadata.Query) ([]metadata.Candidate, []error) {
	registry := s.buildRegistry(ctx)
	result := registry.Search(ctx, query)
	// 只有保留了聚合结果的错误才向上汇报；详情仅给 source 名，不包含 URL/key。
	return result.Candidates, result.Errors
}

// cachedProvider 为每个 provider 增加结果缓存。缓存键由查询与 provider 名组成，
// 不含任何密钥；缓存内容只保存已规范化的候选 JSON。
type cachedProvider struct {
	provider metadata.Provider
	service  *Service
}

func (p *cachedProvider) Name() string { return p.provider.Name() }

func (p *cachedProvider) Search(ctx context.Context, query metadata.Query) ([]metadata.Candidate, error) {
	key := query.CacheKey()
	if entry, ok, err := p.service.store.GetMetadataCache(ctx, key, p.provider.Name(), p.service.cacheTTL); err == nil && ok {
		var cached []metadata.Candidate
		if json.Unmarshal([]byte(entry.ResponseJSON), &cached) == nil {
			return cached, nil
		}
		// 缓存损坏时按未命中处理，不返回错误。
	}
	candidates, err := p.provider.Search(ctx, query)
	if err != nil {
		return nil, err
	}
	if len(candidates) > 0 {
		if raw, marshalErr := json.Marshal(candidates); marshalErr == nil {
			if putErr := p.service.store.PutMetadataCache(ctx, key, p.provider.Name(), string(raw), p.service.now().UTC()); putErr != nil {
				p.service.logger.Warn("写入元数据缓存失败", "provider", p.provider.Name(), "error", putErr)
			}
		}
	}
	return candidates, nil
}

func (p *cachedProvider) ByISBN(ctx context.Context, isbn string) (*metadata.Candidate, error) {
	// ByISBN 与 Search 共用缓存空间，但键上加 isbn-only 前缀，避免混用。
	normalized := metadata.Query{ISBN: isbn}.Normalized()
	if normalized.ISBN == "" {
		return nil, metadata.ErrNoResult
	}
	key := "isbn-only:" + normalized.CacheKey()
	if entry, ok, err := p.service.store.GetMetadataCache(ctx, key, p.provider.Name(), p.service.cacheTTL); err == nil && ok {
		var cached metadata.Candidate
		if json.Unmarshal([]byte(entry.ResponseJSON), &cached) == nil {
			return &cached, nil
		}
	}
	candidate, err := p.provider.ByISBN(ctx, isbn)
	if err != nil {
		return nil, err
	}
	if candidate != nil {
		if raw, marshalErr := json.Marshal(candidate); marshalErr == nil {
			_ = p.service.store.PutMetadataCache(ctx, key, p.provider.Name(), string(raw), p.service.now().UTC())
		}
	}
	return candidate, nil
}

// applyCandidateCover 下载候选封面并写入派生缓存；仅在书籍仍无封面时生效。
// 返回写入的来源名（provider），空表示没有可写入的封面。
func (s *Service) applyCandidateCover(ctx context.Context, snapshot store.MetadataSnapshot, candidate metadata.Candidate) (string, error) {
	if strings.TrimSpace(candidate.CoverURL) == "" {
		return "", nil
	}
	if snapshot.CoverResourceID != nil && strings.TrimSpace(*snapshot.CoverResourceID) != "" {
		// 已有封面时不下载、不写库，避免覆盖用户现有封面。
		return "", nil
	}
	// 只有候选来源就是用户显式允许私网的自建源、且封面与源同主机时，才
	// 放宽 SSRF 校验；其余封面一律走严格白名单。
	allowPrivate := s.coverAllowsPrivate(ctx, candidate)
	data, err := s.fetcher.GetImage(ctx, candidate.CoverURL, metadata.FetchOptions{
		Timeout:      10 * time.Second,
		MaxBytes:     metadata.MaxCoverBytes,
		AllowPrivate: allowPrivate,
	})
	if err != nil {
		return "", err
	}
	// 只接受可解码的图片；外部 HTML/错误页不会进入缓存。
	grid, detail, err := covers.GenerateJPEGsSafely(data)
	if err != nil {
		return "", err
	}
	// 写入当前索引版本目录：书籍此前的 cover_resource_id 为空，因此不会与
	// 既有派生封面冲突；books.index_version 保持不变，阅读器 manifest 的
	// 索引版本语义不受影响。
	version := snapshot.IndexVersion
	if err := covers.WriteFiles(s.cacheDir, snapshot.BookID, version, grid, detail); err != nil {
		return "", err
	}
	source := strings.TrimSpace(candidate.Source)
	if source == "" {
		source = "external"
	}
	written, err := s.store.SetBookCoverResource(ctx, snapshot.BookID, "cover:"+formatInt(version), source, s.now().UTC())
	if err != nil {
		return "", err
	}
	if !written {
		return "", nil
	}
	return source, nil
}

// coverAllowsPrivate 判定封面地址是否与某个显式允许私网的来源同主机。
// 只按主机匹配、不要求 source 名一致：用户手动粘贴的封面地址只要属于已
// 授权的内网源主机，也应可用；其余地址仍走严格白名单。
func (s *Service) coverAllowsPrivate(ctx context.Context, candidate metadata.Candidate) bool {
	if strings.TrimSpace(candidate.CoverURL) == "" {
		return false
	}
	records, err := s.store.ListMetadataProviders(ctx, true)
	if err != nil {
		return false
	}
	coverURL, parseErr := url.Parse(candidate.CoverURL)
	if parseErr != nil {
		return false
	}
	coverHost := strings.ToLower(coverURL.Hostname())
	if coverHost == "" {
		return false
	}
	for _, record := range records {
		if !record.AllowPrivate {
			continue
		}
		baseURL, parseErr := url.Parse(record.BaseURL)
		if parseErr != nil || baseURL.Hostname() == "" {
			continue
		}
		if strings.EqualFold(baseURL.Hostname(), coverHost) {
			return true
		}
	}
	return false
}

// newRandomID 生成 32 位十六进制 ID。
func newRandomID() (string, error) {
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw), nil
}

func formatInt(value int64) string {
	return strconv.FormatInt(value, 10)
}

// slogAdapter 把 slog.Logger 适配为 metadata.Logger。
type slogAdapter struct {
	logger interface {
		Warn(msg string, args ...any)
		Info(msg string, args ...any)
	}
}

func (a slogAdapter) Warn(msg string, args ...any) {
	if a.logger != nil {
		a.logger.Warn(msg, args...)
	}
}

func (a slogAdapter) Info(msg string, args ...any) {
	if a.logger != nil {
		a.logger.Info(msg, args...)
	}
}
