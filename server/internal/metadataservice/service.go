// Package metadataservice 把 metadata provider 与本地书库连接起来：索引完成后
// 自动补写缺失字段、手动刷新、候选检索与字段级 apply、封面下载与保存。
//
// 所有路径都必须满足：外部失败不改变本地元数据；只填空字段；不覆盖用户手动
// 改名；不把外部 HTML 或密钥写进数据库、日志或响应。
package metadataservice

import (
	"context"
	"errors"
	"log/slog"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"iread/server/internal/metadata"
	"iread/server/internal/store"
)

// 配置与预算。
const (
	// DefaultCacheTTL 是 provider 结果缓存有效期。
	DefaultCacheTTL = 7 * 24 * time.Hour
	// maxCandidates 是单次返回给前端的候选上限。
	maxCandidates = 20
	// maxFieldRunes 是单个文本字段的合理上限。
	maxFieldRunes = 500
	// maxAuthors 是作者数量上限。
	maxAuthors = 20
	// autoFetchTimeout 是自动抓取的独立预算；不与索引任务共享取消。
	autoFetchTimeout = metadata.DefaultTotalBudget + 5*time.Second
)

// Config 构造服务。
type Config struct {
	Store    *store.Store
	CacheDir string
	Logger   *slog.Logger
	// Providers 是内置 provider 名称顺序；空表示只用外部 provider。
	Providers []string
	// GoogleBooksAPIKey 仅注入 Google Books provider。
	GoogleBooksAPIKey string
	// DoubanEnabled 控制豆瓣 provider。
	DoubanEnabled bool
	// Auto 控制索引完成后是否自动抓取。
	Auto bool
	// HTTPClient 用于测试注入；为空时使用默认客户端。
	HTTPClient metadata.HTTPDoer
	// Now 用于测试固定时间。
	Now func() time.Time
	// CacheTTL 覆盖默认缓存有效期。
	CacheTTL time.Duration
}

// Error 是可直接映射为错误包络的领域错误。
type Error struct {
	Status  int
	Code    string
	Message string
	Field   string
	Reason  string
}

func (e *Error) Error() string { return e.Code }

func newError(status int, code, message string) *Error {
	return &Error{Status: status, Code: code, Message: message}
}

// Service 是元数据抓取与应用服务。
type Service struct {
	previewMu     sync.Mutex
	previews      []coverPreview
	store         *store.Store
	logger        *slog.Logger
	auto          bool
	cacheTTL      time.Duration
	now           func() time.Time
	fetcher       *metadata.Fetcher
	privateCovers *metadata.Fetcher

	mu      sync.Mutex
	builtin []metadata.Provider
	// inFlight 防止同一本书并发自动抓取；值是 struct{}。
	inFlight sync.Map
}

// NewService 校验依赖并返回服务。
func NewService(cfg Config) (*Service, error) {
	if cfg.Store == nil {
		return nil, errors.New("metadataservice: store 不能为空")
	}
	if strings.TrimSpace(cfg.CacheDir) == "" {
		return nil, errors.New("metadataservice: cache 目录不能为空")
	}
	logger := cfg.Logger
	if logger == nil {
		logger = slog.Default()
	}
	now := cfg.Now
	if now == nil {
		now = time.Now
	}
	cacheTTL := cfg.CacheTTL
	if cacheTTL <= 0 {
		cacheTTL = DefaultCacheTTL
	}
	client := cfg.HTTPClient
	privateCovers := client
	if client == nil {
		// 默认客户端在拨号阶段再次校验 IP，防止 DNS 重绑定；私有源由
		// 各自的 ExternalProvider 使用 allowPrivate 客户端。
		client = metadata.NewSafeClient(false, 10*time.Second)
		// 仅注册并启用的同源封面允许私网拨号，禁止转发至代理和重定向地址。
		privateCovers = metadata.NewSafeClient(true, 10*time.Second)
	}
	service := &Service{
		store:         cfg.Store,
		logger:        logger,
		auto:          cfg.Auto,
		cacheTTL:      cacheTTL,
		now:           now,
		fetcher:       metadata.NewFetcher(client),
		privateCovers: metadata.NewFetcher(privateCovers),
	}
	service.builtin = buildBuiltinProviders(cfg.Providers, cfg.GoogleBooksAPIKey, cfg.DoubanEnabled, service.fetcher)
	return service, nil
}

// AutoEnabled 返回自动抓取开关。
func (s *Service) AutoEnabled() bool {
	return s != nil && s.auto
}

// BuiltinProviders 返回当前内置 provider 名称顺序。
func (s *Service) BuiltinProviders() []string {
	if s == nil {
		return []string{}
	}
	names := make([]string, 0, len(s.builtin))
	for _, provider := range s.builtin {
		names = append(names, provider.Name())
	}
	return names
}

// buildBuiltinProviders 按配置顺序构建内置 provider；未知名称已由 config
// 拒绝，这里再忽略一次以防直接构造 Service 时传入脏数据。
func buildBuiltinProviders(names []string, googleKey string, doubanEnabled bool, fetcher *metadata.Fetcher) []metadata.Provider {
	providers := make([]metadata.Provider, 0, len(names))
	for index, rawName := range names {
		switch strings.ToLower(strings.TrimSpace(rawName)) {
		case "google":
			providers = append(providers, metadata.NewGoogleBooksProvider("", googleKey, fetcher, index))
		case "openlibrary":
			providers = append(providers, metadata.NewOpenLibraryProvider("", fetcher, index))
		case "douban":
			if doubanEnabled {
				providers = append(providers, metadata.NewDoubanProvider("", fetcher, index))
			}
		}
	}
	return providers
}

// FetchAfterIndex 实现 jobs.MetadataHook：索引成功后异步补写缺失字段。
// 该方法必须快速返回；实际网络工作在后台 goroutine 内完成。
func (s *Service) FetchAfterIndex(ctx context.Context, bookID string) {
	if s == nil || !s.auto || strings.TrimSpace(bookID) == "" {
		return
	}
	if _, loaded := s.inFlight.LoadOrStore(bookID, struct{}{}); loaded {
		return
	}
	go func() {
		defer s.inFlight.Delete(bookID)
		// 不继承索引任务的取消：索引已提交，自动抓取是独立的可选工作。
		fetchCtx, cancel := context.WithTimeout(context.Background(), autoFetchTimeout)
		defer cancel()
		if _, apiErr := s.Refresh(fetchCtx, bookID, true); apiErr != nil {
			s.logger.Warn("自动元数据抓取失败，保留本地元数据", "bookId", bookID, "reason", apiErr.Code)
		}
	}()
}

// CandidateDTO 是候选的 API 投影。
type CandidateDTO struct {
	Title       string   `json:"title"`
	Subtitle    string   `json:"subtitle,omitempty"`
	Authors     []string `json:"authors"`
	Publisher   string   `json:"publisher,omitempty"`
	PublishedAt string   `json:"publishedAt,omitempty"`
	Language    string   `json:"language,omitempty"`
	Identifier  string   `json:"identifier,omitempty"`
	Series      string   `json:"series,omitempty"`
	SeriesIndex *float64 `json:"seriesIndex,omitempty"`
	CoverURL    string   `json:"coverUrl,omitempty"`
	Source      string   `json:"source"`
	Score       float64  `json:"score"`
}

func candidateDTO(candidate metadata.Candidate) CandidateDTO {
	authors := candidate.Authors
	if authors == nil {
		authors = []string{}
	}
	return CandidateDTO{
		Title:       candidate.Title,
		Subtitle:    candidate.Subtitle,
		Authors:     authors,
		Publisher:   candidate.Publisher,
		PublishedAt: candidate.PublishedAt,
		Language:    candidate.Language,
		Identifier:  candidate.Identifier,
		Series:      candidate.Series,
		SeriesIndex: candidate.SeriesIndex,
		CoverURL:    candidate.CoverURL,
		Source:      candidate.Source,
		Score:       candidate.Score,
	}
}

// RefreshResult 汇总一次抓取实际补写的字段与失败源。
// RefreshResult 汇报补写字段；已有封面时通过 CoverCandidate 让前端确认是否替换。
type RefreshResult struct {
	BookID         string
	Filled         []string
	CoverFilled    bool
	MetadataSource string
	CoverSource    string
	CoverCandidate *CoverCandidate
	FetchedAt      string
	FailedSources  []string
	Candidates     int
}

// CoverCandidate 是刷新时发现但尚未写入的候选封面。
type CoverCandidate struct {
	URL    string `json:"url"`
	Source string `json:"source"`
}

// Refresh 为指定书籍抓取候选并只补写缺失字段。
func (s *Service) Refresh(ctx context.Context, bookID string, applyCover bool) (RefreshResult, *Error) {
	snapshot, err := s.store.GetMetadataSnapshot(ctx, bookID)
	if err != nil {
		if errors.Is(err, store.ErrBookNotFound) {
			return RefreshResult{}, newError(404, "not_found", "书籍不存在")
		}
		s.logger.Error("读取元数据快照失败", "bookId", bookID, "error", err)
		return RefreshResult{}, newError(500, "internal_error", "服务器内部错误")
	}
	query := QueryForSnapshot(snapshot)
	if query.Empty() {
		return RefreshResult{}, newError(422, "invalid_request", "缺少可用于检索的书名或 ISBN")
	}

	if apiErr := s.authorize(ctx, bookID, "metadata"); apiErr != nil {
		return RefreshResult{}, apiErr
	}
	candidates, providerErrors := s.search(ctx, query)
	result := RefreshResult{
		BookID:        bookID,
		Candidates:    len(candidates),
		FailedSources: providerErrorNames(providerErrors),
	}
	if len(candidates) == 0 {
		// 无候选同样记录抓取时间，便于前端区分“未抓到”与“从未尝试”。
		fetchedAt := s.now().UTC()
		if _, fillErr := s.store.FillBookMetadata(ctx, bookID, store.MetadataFields{},
			store.MetadataFillInfo{FetchedAt: fetchedAt}); fillErr != nil {
			s.logger.Warn("记录元数据抓取时间失败", "bookId", bookID, "error", fillErr)
		}
		result.FetchedAt = fetchedAt.Format(time.RFC3339)
		return result, nil
	}

	best := s.preferredCandidate(ctx, candidates)
	info := store.MetadataFillInfo{MetadataSource: best.Source, FetchedAt: s.now().UTC()}
	filled, err := s.store.FillBookMetadata(ctx, bookID, fieldsFromCandidate(best), info)
	if err != nil {
		s.logger.Error("补写元数据失败", "bookId", bookID, "error", err)
		return RefreshResult{}, newError(500, "internal_error", "服务器内部错误")
	}
	result.MetadataSource = best.Source
	result.FetchedAt = info.FetchedAt.Format(time.RFC3339)
	result.Filled = filled

	// 只有本次填入空标题才允许升级显示名，避免并发候选各自覆盖显示名。
	if slices.Contains(filled, "title") {
		if updated, updateErr := s.store.FillBookDisplayTitle(ctx, bookID, clampField(strings.TrimSpace(best.Title))); updateErr != nil {
			s.logger.Warn("更新显示书名失败", "bookId", bookID, "error", updateErr)
		} else if updated {
			result.Filled = appendUnique(result.Filled, "displayTitle")
		}
	}

	hasCover := snapshot.CoverResourceID != nil && strings.TrimSpace(*snapshot.CoverResourceID) != ""
	if applyCover && !hasCover {
		if coverSource, coverErr := s.applyCandidateCover(ctx, snapshot, best, false); coverErr != nil {
			// 封面失败只记录；已补写的文本字段保留。
			s.logger.Warn("候选封面下载失败，保留原有封面", "bookId", bookID, "error", coverErr)
		} else if coverSource != "" {
			result.CoverFilled = true
			result.CoverSource = coverSource
		}
	} else if hasCover && strings.TrimSpace(best.CoverURL) != "" {
		// 已有封面时不自动替换，交给前端预览确认。
		s.rememberCover(bookID, best)
		result.CoverCandidate = &CoverCandidate{
			URL:    strings.TrimSpace(best.CoverURL),
			Source: best.Source,
		}
	}
	return result, nil
}

// preferredCandidate 按用户配置的字段来源优先级挑选候选。默认使用评分最高
// 的候选；配置了 title 或 author 的来源顺序时，优先选择首个匹配该顺序的源。
// 该函数只影响“选哪一条候选”，不改变“只填空字段”的写入规则。
func (s *Service) preferredCandidate(ctx context.Context, candidates []metadata.Candidate) metadata.Candidate {
	if len(candidates) == 0 {
		return metadata.Candidate{}
	}
	priority, err := s.store.GetMetadataFieldPriority(ctx)
	if err != nil || len(priority) == 0 {
		return candidates[0]
	}
	order := make([]string, 0, 8)
	seen := map[string]bool{}
	for _, field := range []string{"title", "author", "cover", "series"} {
		for _, source := range priority[field] {
			if seen[source] {
				continue
			}
			seen[source] = true
			order = append(order, source)
		}
	}
	if len(order) == 0 {
		return candidates[0]
	}
	for _, source := range order {
		for _, candidate := range candidates {
			if candidate.Source == source {
				return candidate
			}
		}
	}
	return candidates[0]
}

// SearchCandidates 手动检索候选；query 为空时回退到书籍自身元数据。
func (s *Service) SearchCandidates(ctx context.Context, bookID, query string) ([]CandidateDTO, *Error) {
	snapshot, err := s.store.GetMetadataSnapshot(ctx, bookID)
	if err != nil {
		if errors.Is(err, store.ErrBookNotFound) {
			return nil, newError(404, "not_found", "书籍不存在")
		}
		s.logger.Error("读取元数据快照失败", "bookId", bookID, "error", err)
		return nil, newError(500, "internal_error", "服务器内部错误")
	}
	searchQuery := QueryForSnapshot(snapshot)
	if trimmed := strings.TrimSpace(query); trimmed != "" {
		if utf8.RuneCountInString(trimmed) > maxFieldRunes || strings.ContainsRune(trimmed, 0) {
			return nil, &Error{Status: 422, Code: "invalid_request", Message: "检索词过长或包含非法字符", Field: "q", Reason: "invalid_value"}
		}
		searchQuery = metadata.Query{Title: trimmed}
	}
	if searchQuery.Empty() {
		return nil, newError(422, "invalid_request", "缺少可用于检索的书名或 ISBN")
	}
	if apiErr := s.authorize(ctx, bookID, "candidates"); apiErr != nil {
		return nil, apiErr
	}
	candidates, _ := s.search(ctx, searchQuery)
	dtos := make([]CandidateDTO, 0, len(candidates))
	for _, candidate := range candidates {
		s.rememberCover(bookID, candidate)
		dtos = append(dtos, candidateDTO(candidate))
	}
	return dtos, nil
}

// ApplySelection 把用户选中的字段写入书籍；只写请求明确指定的字段。
type ApplySelection struct {
	Source      string
	Title       *string
	Subtitle    *string
	Authors     []string
	Publisher   *string
	PublishedAt *string
	Language    *string
	Identifier  *string
	Series      *string
	SeriesIndex *float64
	CoverURL    string
	// ReplaceCover 为 true 时允许替换已有封面；默认 false，只补空封面。
	ReplaceCover bool
	// ApplyTitleToDisplay 控制是否同时更新未改名的显示书名。
	ApplyTitleToDisplay bool
}

// ApplyResult 汇报实际写入的字段。
type ApplyResult struct {
	BookID      string
	Filled      []string
	CoverFilled bool
}

// Apply 应用用户选中的字段。只允许填空白字段，避免覆盖手动元数据。
func (s *Service) Apply(ctx context.Context, bookID string, selection ApplySelection) (ApplyResult, *Error) {
	snapshot, err := s.store.GetMetadataSnapshot(ctx, bookID)
	if err != nil {
		if errors.Is(err, store.ErrBookNotFound) {
			return ApplyResult{}, newError(404, "not_found", "书籍不存在")
		}
		s.logger.Error("读取元数据快照失败", "bookId", bookID, "error", err)
		return ApplyResult{}, newError(500, "internal_error", "服务器内部错误")
	}

	fields := store.MetadataFields{
		Title:       validatedText(selection.Title),
		Subtitle:    validatedText(selection.Subtitle),
		Authors:     validatedAuthors(selection.Authors),
		Publisher:   validatedText(selection.Publisher),
		PublishedAt: validatedText(selection.PublishedAt),
		Language:    validatedText(selection.Language),
		Identifier:  validatedText(selection.Identifier),
		Series:      validatedText(selection.Series),
		SeriesIndex: selection.SeriesIndex,
	}
	for field, value := range map[string]*string{
		"title": selection.Title, "subtitle": selection.Subtitle,
		"publisher": selection.Publisher, "publishedAt": selection.PublishedAt,
		"language": selection.Language, "identifier": selection.Identifier,
		"series": selection.Series,
	} {
		if value != nil && utf8.RuneCountInString(strings.TrimSpace(*value)) > maxFieldRunes*4 {
			return ApplyResult{}, &Error{Status: 422, Code: "invalid_request", Message: field + " 过长", Field: field, Reason: "too_long"}
		}
	}
	if selection.SeriesIndex != nil && (*selection.SeriesIndex < 0 || *selection.SeriesIndex > 1_000_000) {
		return ApplyResult{}, &Error{Status: 422, Code: "invalid_request", Message: "seriesIndex 超出允许范围", Field: "seriesIndex", Reason: "invalid_value"}
	}

	// 封面下载依赖网络与外部地址；先完成下载与派生，再写文本字段，避免
	// 封面失败时留下“文本已写、接口报错”的部分成功。默认只补空封面；
	// ReplaceCover 为显式确认后的替换，允许覆盖已有封面。
	var coverSource string
	var coverErr error
	if strings.TrimSpace(selection.CoverURL) != "" {
		coverSource, coverErr = s.applyCandidateCover(ctx, snapshot, metadata.Candidate{
			CoverURL: selection.CoverURL, Source: selection.Source,
		}, selection.ReplaceCover)
		if coverErr != nil {
			return ApplyResult{}, coverApplyError(coverErr)
		}
	}

	info := store.MetadataFillInfo{MetadataSource: strings.TrimSpace(selection.Source), FetchedAt: s.now().UTC()}
	filled, err := s.store.FillBookMetadata(ctx, bookID, fields, info)
	if err != nil {
		s.logger.Error("应用元数据失败", "bookId", bookID, "error", err)
		return ApplyResult{}, newError(500, "internal_error", "服务器内部错误")
	}
	result := ApplyResult{BookID: bookID, Filled: filled}
	if selection.ApplyTitleToDisplay && fields.Title != nil && slices.Contains(filled, "title") {
		if updated, updateErr := s.store.FillBookDisplayTitle(ctx, bookID, *fields.Title); updateErr != nil {
			s.logger.Warn("更新显示书名失败", "bookId", bookID, "error", updateErr)
		} else if updated {
			result.Filled = appendUnique(result.Filled, "displayTitle")
		}
	}
	result.CoverFilled = coverSource != ""
	return result, nil
}

// ProviderSummary 是外部 provider 的脱敏投影。
type ProviderSummary struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	BaseURL      string `json:"baseUrl"`
	AuthHeader   string `json:"authHeader,omitempty"`
	HasAuthValue bool   `json:"hasAuthValue"`
	Enabled      bool   `json:"enabled"`
	Priority     int    `json:"priority"`
	AllowPrivate bool   `json:"allowPrivate"`
}

// ProviderInput 是创建/更新外部 provider 的输入。
type ProviderInput struct {
	Name         string
	BaseURL      string
	AuthHeader   *string
	AuthValue    *string
	Enabled      bool
	Priority     int
	AllowPrivate bool
}

// ListProviders 返回外部 provider（脱敏）与内置 provider 名称。
func (s *Service) ListProviders(ctx context.Context) ([]ProviderSummary, []string, *Error) {
	providers, err := s.store.ListMetadataProviders(ctx, false)
	if err != nil {
		s.logger.Error("读取元数据源失败", "error", err)
		return nil, nil, newError(500, "internal_error", "服务器内部错误")
	}
	summaries := make([]ProviderSummary, 0, len(providers))
	for _, provider := range providers {
		summaries = append(summaries, providerSummary(provider))
	}
	return summaries, s.BuiltinProviders(), nil
}

// CreateProvider 新建外部 provider。
func (s *Service) CreateProvider(ctx context.Context, input ProviderInput) (ProviderSummary, *Error) {
	validated, apiErr := validateProviderInput(input)
	if apiErr != nil {
		return ProviderSummary{}, apiErr
	}
	id, err := newRandomID()
	if err != nil {
		return ProviderSummary{}, newError(500, "internal_error", "服务器内部错误")
	}
	provider, err := s.store.CreateMetadataProvider(ctx, store.MetadataProviderParams{
		ID:           id,
		Name:         validated.Name,
		BaseURL:      validated.BaseURL,
		AuthHeader:   validated.AuthHeader,
		AuthValue:    validated.AuthValue,
		Enabled:      validated.Enabled,
		Priority:     validated.Priority,
		AllowPrivate: validated.AllowPrivate,
	})
	if errors.Is(err, store.ErrMetadataProviderNameTaken) {
		return ProviderSummary{}, &Error{Status: 409, Code: "state_conflict", Message: "元数据源名称已存在", Field: "name", Reason: "duplicate"}
	}
	if err != nil {
		s.logger.Error("创建元数据源失败", "error", err)
		return ProviderSummary{}, newError(500, "internal_error", "服务器内部错误")
	}
	return providerSummary(provider), nil
}

// UpdateProvider 更新外部 provider；认证字段留空可保留，凭据只能留在原连接。
func (s *Service) UpdateProvider(ctx context.Context, id string, input ProviderInput) (ProviderSummary, *Error) {
	validated, apiErr := validateProviderInput(input)
	if apiErr != nil {
		return ProviderSummary{}, apiErr
	}
	provider, err := s.store.UpdateMetadataProvider(ctx, id, store.MetadataProviderParams{
		Name:         validated.Name,
		BaseURL:      validated.BaseURL,
		AuthHeader:   validated.AuthHeader,
		AuthValue:    validated.AuthValue,
		Enabled:      validated.Enabled,
		Priority:     validated.Priority,
		AllowPrivate: validated.AllowPrivate,
	})
	if errors.Is(err, store.ErrMetadataProviderNotFound) {
		return ProviderSummary{}, newError(404, "not_found", "元数据源不存在")
	}
	if errors.Is(err, store.ErrMetadataProviderNameTaken) {
		return ProviderSummary{}, &Error{Status: 409, Code: "state_conflict", Message: "元数据源名称已存在", Field: "name", Reason: "duplicate"}
	}
	if errors.Is(err, store.ErrMetadataProviderAuthChangeRequired) {
		return ProviderSummary{}, &Error{Status: 422, Code: "invalid_request", Message: "地址或认证头已更改，请填写新认证值或清除已有凭据", Field: "authValue", Reason: "credential_update_required"}
	}
	if err != nil {
		s.logger.Error("更新元数据源失败", "id", id, "error", err)
		return ProviderSummary{}, newError(500, "internal_error", "服务器内部错误")
	}
	return providerSummary(provider), nil
}

// DeleteProvider 删除外部 provider。
func (s *Service) DeleteProvider(ctx context.Context, id string) *Error {
	err := s.store.DeleteMetadataProvider(ctx, id)
	if errors.Is(err, store.ErrMetadataProviderNotFound) {
		return newError(404, "not_found", "元数据源不存在")
	}
	if err != nil {
		s.logger.Error("删除元数据源失败", "id", id, "error", err)
		return newError(500, "internal_error", "服务器内部错误")
	}
	return nil
}

// GetFieldPriority 返回字段来源优先级；无记录时返回空 map。
func (s *Service) GetFieldPriority(ctx context.Context) (map[string][]string, *Error) {
	priority, err := s.store.GetMetadataFieldPriority(ctx)
	if err != nil {
		s.logger.Error("读取字段优先级失败", "error", err)
		return nil, newError(500, "internal_error", "服务器内部错误")
	}
	return priority, nil
}

// PutFieldPriority 校验字段名与来源列表后保存。
func (s *Service) PutFieldPriority(ctx context.Context, priority map[string][]string) *Error {
	allowedFields := map[string]bool{"title": true, "author": true, "cover": true, "series": true}
	cleaned := map[string][]string{}
	for field, sources := range priority {
		if !allowedFields[field] {
			return &Error{Status: 422, Code: "invalid_request", Message: "不支持的字段", Field: field, Reason: "unknown_field"}
		}
		seen := map[string]bool{}
		values := make([]string, 0, len(sources))
		for _, source := range sources {
			trimmed := strings.TrimSpace(source)
			if trimmed == "" || seen[trimmed] {
				continue
			}
			if utf8.RuneCountInString(trimmed) > 100 {
				return &Error{Status: 422, Code: "invalid_request", Message: "来源名称过长", Field: field, Reason: "too_long"}
			}
			seen[trimmed] = true
			values = append(values, trimmed)
		}
		cleaned[field] = values
	}
	if err := s.store.PutMetadataFieldPriority(ctx, cleaned); err != nil {
		s.logger.Error("保存字段优先级失败", "error", err)
		return newError(500, "internal_error", "服务器内部错误")
	}
	return nil
}

// providerSummary 永不返回 authValue。
func providerSummary(provider store.MetadataProvider) ProviderSummary {
	summary := ProviderSummary{
		ID:           provider.ID,
		Name:         provider.Name,
		BaseURL:      provider.BaseURL,
		Enabled:      provider.Enabled,
		Priority:     provider.Priority,
		AllowPrivate: provider.AllowPrivate,
		HasAuthValue: provider.AuthValue != nil && strings.TrimSpace(*provider.AuthValue) != "",
	}
	if provider.AuthHeader != nil {
		summary.AuthHeader = *provider.AuthHeader
	}
	return summary
}

func validateProviderInput(input ProviderInput) (ProviderInput, *Error) {
	name := strings.TrimSpace(input.Name)
	if name == "" || utf8.RuneCountInString(name) > 100 || strings.ContainsRune(name, 0) {
		return ProviderInput{}, &Error{Status: 422, Code: "invalid_request", Message: "name 不能为空且不超过 100 字符", Field: "name", Reason: "invalid_value"}
	}
	baseURL := strings.TrimSpace(input.BaseURL)
	if len(baseURL) == 0 || len(baseURL) > 500 {
		return ProviderInput{}, &Error{Status: 422, Code: "invalid_request", Message: "baseUrl 无效", Field: "baseUrl", Reason: "invalid_value"}
	}
	parsed, err := url.Parse(baseURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" || parsed.User != nil {
		return ProviderInput{}, &Error{Status: 422, Code: "invalid_request", Message: "baseUrl 必须是 http/https 绝对地址", Field: "baseUrl", Reason: "invalid_value"}
	}
	if err := metadata.CheckURL(baseURL, input.AllowPrivate); err != nil {
		return ProviderInput{}, &Error{Status: 422, Code: "invalid_request", Message: "baseUrl 指向保留地址；如确为内网源请显式允许私网", Field: "baseUrl", Reason: "blocked_url"}
	}
	if input.AuthHeader != nil {
		authHeader := strings.TrimSpace(*input.AuthHeader)
		if len(authHeader) > 200 || strings.ContainsAny(authHeader, "\r\n") {
			return ProviderInput{}, &Error{Status: 422, Code: "invalid_request", Message: "authHeader 无效", Field: "authHeader", Reason: "invalid_value"}
		}
		input.AuthHeader = &authHeader
	}
	if input.Priority < 0 || input.Priority > 100000 {
		return ProviderInput{}, &Error{Status: 422, Code: "invalid_request", Message: "priority 必须在 0 到 100000 之间", Field: "priority", Reason: "invalid_value"}
	}
	if input.AuthValue != nil {
		if len(*input.AuthValue) > 2000 || strings.ContainsAny(*input.AuthValue, "\r\n") {
			return ProviderInput{}, &Error{Status: 422, Code: "invalid_request", Message: "authValue 无效", Field: "authValue", Reason: "invalid_value"}
		}
	}
	validated := input
	validated.Name = name
	validated.BaseURL = strings.TrimRight(baseURL, "/")
	return validated, nil
}

// fieldsFromCandidate 把候选转为只包含非空字段的补写请求。
func fieldsFromCandidate(candidate metadata.Candidate) store.MetadataFields {
	fields := store.MetadataFields{
		Authors: append([]string(nil), candidate.Authors...),
	}
	if title := clampField(strings.TrimSpace(candidate.Title)); title != "" {
		fields.Title = &title
	}
	if subtitle := clampField(strings.TrimSpace(candidate.Subtitle)); subtitle != "" {
		fields.Subtitle = &subtitle
	}
	if publisher := clampField(strings.TrimSpace(candidate.Publisher)); publisher != "" {
		fields.Publisher = &publisher
	}
	if publishedAt := clampField(strings.TrimSpace(candidate.PublishedAt)); publishedAt != "" {
		fields.PublishedAt = &publishedAt
	}
	if language := clampField(strings.TrimSpace(candidate.Language)); language != "" {
		fields.Language = &language
	}
	if identifier := clampField(strings.TrimSpace(candidate.Identifier)); identifier != "" {
		fields.Identifier = &identifier
	}
	if series := clampField(strings.TrimSpace(candidate.Series)); series != "" {
		fields.Series = &series
	}
	if candidate.SeriesIndex != nil && *candidate.SeriesIndex >= 0 {
		fields.SeriesIndex = candidate.SeriesIndex
	}
	if len(fields.Authors) > maxAuthors {
		fields.Authors = fields.Authors[:maxAuthors]
	}
	return fields
}

func validatedText(value *string) *string {
	if value == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*value)
	if trimmed == "" {
		return nil
	}
	clamped := clampField(trimmed)
	return &clamped
}

func validatedAuthors(authors []string) []string {
	result := make([]string, 0, len(authors))
	seen := map[string]bool{}
	for _, author := range authors {
		trimmed := clampField(strings.TrimSpace(author))
		if trimmed == "" || seen[strings.ToLower(trimmed)] {
			continue
		}
		seen[strings.ToLower(trimmed)] = true
		result = append(result, trimmed)
		if len(result) >= maxAuthors {
			break
		}
	}
	return result
}

func clampField(value string) string {
	if utf8.RuneCountInString(value) <= maxFieldRunes {
		return value
	}
	runes := []rune(value)
	return string(runes[:maxFieldRunes])
}

func appendUnique(values []string, value string) []string {
	for _, existing := range values {
		if existing == value {
			return values
		}
	}
	return append(values, value)
}

func providerErrorNames(errs []error) []string {
	names := make([]string, 0, len(errs))
	seen := map[string]bool{}
	for _, err := range errs {
		name := "unknown"
		var providerErr *metadata.ProviderError
		if errors.As(err, &providerErr) {
			name = providerErr.Provider
		}
		if seen[name] {
			continue
		}
		seen[name] = true
		names = append(names, name)
	}
	return names
}

func coverApplyError(err error) *Error {
	var apiErr *Error
	if errors.As(err, &apiErr) {
		return apiErr
	}
	if metadata.IsBlockedURLError(err) {
		return &Error{Status: 422, Code: "invalid_request", Message: "封面地址被安全策略拒绝", Field: "coverUrl", Reason: "blocked_url"}
	}
	return newError(502, "metadata_unavailable", "封面下载失败，请稍后重试")
}

func (s *Service) authorize(ctx context.Context, bookID, action string) *Error {
	allowed, err := s.store.AuthorizeContentAccess(ctx, bookID, action)
	if err != nil {
		return newError(500, "internal_error", "无法确认联网权限")
	}
	if !allowed {
		return newError(403, "content_offline", "隐私设置不允许访问外部内容服务")
	}
	return nil
}

type coverPreview struct {
	bookID  string
	url     string
	source  string
	expires time.Time
}

// 只允许预览近期已返回给这本书的候选，不能将调用方提供的任意 URL 当作图片源。
func (s *Service) rememberCover(bookID string, candidate metadata.Candidate) {
	url := strings.TrimSpace(candidate.CoverURL)
	if url == "" || len(url) > 8192 {
		return
	}
	s.previewMu.Lock()
	defer s.previewMu.Unlock()
	const maxCandidates = 128
	if len(s.previews) >= maxCandidates {
		s.previews = s.previews[1:]
	}
	s.previews = append(s.previews, coverPreview{bookID, url, candidate.Source, s.now().Add(10 * time.Minute)})
}

func (s *Service) PreviewCover(ctx context.Context, bookID, url string) ([]byte, *Error) {
	s.previewMu.Lock()
	var selected *metadata.Candidate
	for _, entry := range s.previews {
		if entry.bookID == bookID && entry.url == url && entry.expires.After(s.now()) {
			selected = &metadata.Candidate{CoverURL: url, Source: entry.source}
			break
		}
	}
	s.previewMu.Unlock()
	if selected == nil {
		return nil, newError(404, "not_found", "封面候选已失效，请重新检索")
	}
	_, detail, err := s.fetchCover(ctx, bookID, *selected)
	if err != nil {
		return nil, coverApplyError(err)
	}
	return detail, nil
}
