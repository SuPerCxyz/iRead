package metadataservice

import (
	"context"
	"errors"
	"net/http"
	"time"

	"iread/server/internal/metadata"
	"iread/server/internal/store"
)

type ProbeResult struct {
	OK        bool  `json:"ok"`
	ElapsedMS int64 `json:"elapsedMs"`
	Matches   int   `json:"matches"`
}

func (s *Service) ProbeProvider(ctx context.Context, id string) (ProbeResult, *Error) {
	var result ProbeResult
	provider, err := s.store.MetadataProviderByID(ctx, id)
	if errors.Is(err, store.ErrMetadataProviderNotFound) {
		return result, newError(404, "not_found", "元数据源不存在")
	}
	if err != nil {
		return result, newError(500, "internal_error", "无法读取元数据源")
	}
	if !provider.Enabled {
		return result, newError(409, "provider_disabled", "该来源已停用，请先启用")
	}
	allowed, err := s.store.AuthorizeProviderTest(ctx)
	if err != nil {
		return result, newError(500, "internal_error", "无法确认联网权限")
	}
	if !allowed {
		return result, newError(403, "content_offline", "离线模式下无法测试来源")
	}
	client := metadata.NewSafeClient(provider.AllowPrivate, metadata.DefaultProviderTimeout)
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return metadata.ErrBlockedURL }
	defer client.CloseIdleConnections()
	source := metadata.NewExternalProvider(provider.Name, provider.BaseURL, provider.AuthHeader, provider.AuthValue, provider.AllowPrivate, client, 0)
	start := time.Now()
	matches, err := source.Probe(ctx)
	if err != nil {
		return result, newError(502, "provider_test_failed", "来源未通过测试，请核对地址、认证和搜索响应格式")
	}
	return ProbeResult{OK: true, ElapsedMS: time.Since(start).Milliseconds(), Matches: matches}, nil
}
