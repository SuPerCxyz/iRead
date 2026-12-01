package store

// 在线元数据持久化：provider 配置、字段来源优先级、抓取缓存，以及“只填空
// 字段”的元数据补写。所有写入都以 NULL/空数组判定“缺失”，绝不覆盖已有值。

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

var (
	// ErrMetadataProviderNotFound 表示外部 provider 不存在。
	ErrMetadataProviderNotFound = errors.New("store: metadata provider not found")
	// ErrMetadataProviderNameTaken 表示 provider 名称重复。
	ErrMetadataProviderNameTaken = errors.New("store: metadata provider name taken")
	// ErrMetadataProviderAuthChangeRequired 表示旧认证值不能随连接变更保留。
	ErrMetadataProviderAuthChangeRequired = errors.New("store: metadata provider requires explicit credential update")
)

// MetadataProvider 是用户自行添加的外部元数据源。AuthValue 含敏感信息，
// 只允许服务端读取用于请求头；任何 API 响应都必须脱敏。
type MetadataProvider struct {
	ID           string
	Name         string
	BaseURL      string
	AuthHeader   *string
	AuthValue    *string
	Enabled      bool
	Priority     int
	AllowPrivate bool
	CreatedAt    time.Time
	UpdatedAt    time.Time
}

// MetadataProviderParams 是创建/更新外部 provider 的参数。
type MetadataProviderParams struct {
	ID           string
	Name         string
	BaseURL      string
	AuthHeader   *string
	AuthValue    *string
	Enabled      bool
	Priority     int
	AllowPrivate bool
}

// MetadataCacheEntry 是 provider 结果缓存。
type MetadataCacheEntry struct {
	QueryKey     string
	Source       string
	ResponseJSON string
	FetchedAt    time.Time
}

// MetadataFields 是需要补写的元数据；nil / 空切片表示“该字段不参与补写”。
type MetadataFields struct {
	Title       *string
	Subtitle    *string
	Authors     []string
	Publisher   *string
	PublishedAt *string
	Language    *string
	Identifier  *string
	Series      *string
	SeriesIndex *float64
}

// MetadataFillInfo 记录本次补写的来源与时间，便于前端展示与排障。
type MetadataFillInfo struct {
	MetadataSource string
	CoverSource    string
	FetchedAt      time.Time
}

// CreateMetadataProvider 插入外部 provider；名称唯一。
func (s *Store) CreateMetadataProvider(ctx context.Context, p MetadataProviderParams) (MetadataProvider, error) {
	now := dbTime(s.nowUTC())
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO metadata_providers (
			id, name, base_url, auth_header, auth_value, enabled, priority,
			allow_private, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		p.ID, p.Name, p.BaseURL, metadataCredentialValue(p.AuthHeader), metadataCredentialValue(p.AuthValue),
		boolToInt(p.Enabled), p.Priority, boolToInt(p.AllowPrivate), now, now)
	if err != nil {
		if isUniqueConstraint(err) {
			return MetadataProvider{}, ErrMetadataProviderNameTaken
		}
		return MetadataProvider{}, fmt.Errorf("store: 创建元数据源失败: %w", err)
	}
	return s.MetadataProviderByID(ctx, p.ID)
}

// UpdateMetadataProvider 更新外部 provider。认证值仅在同一连接内留用。
func (s *Store) UpdateMetadataProvider(ctx context.Context, id string, p MetadataProviderParams) (MetadataProvider, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return MetadataProvider{}, fmt.Errorf("store: 开始更新元数据源失败: %w", err)
	}
	defer tx.Rollback()

	current, err := scanMetadataProvider(tx.QueryRowContext(ctx, `SELECT `+metadataProviderColumns+` FROM metadata_providers WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return MetadataProvider{}, ErrMetadataProviderNotFound
	}
	if err != nil {
		return MetadataProvider{}, fmt.Errorf("store: 读取待更新元数据源失败: %w", err)
	}
	if p.AuthValue == nil {
		var currentHeader string
		if current.AuthHeader != nil {
			currentHeader = *current.AuthHeader
		}
		headerChanged := p.AuthHeader != nil && !strings.EqualFold(*p.AuthHeader, currentHeader)
		if hasText(current.AuthValue) && (p.BaseURL != current.BaseURL || headerChanged) {
			return MetadataProvider{}, ErrMetadataProviderAuthChangeRequired
		}
		p.AuthValue = current.AuthValue
	}
	if p.AuthHeader == nil {
		p.AuthHeader = current.AuthHeader
	}
	now := s.nowUTC()
	if !now.After(current.UpdatedAt) {
		now = current.UpdatedAt.Add(time.Nanosecond)
	}
	provider, err := scanMetadataProvider(tx.QueryRowContext(ctx, `
		UPDATE metadata_providers
		SET name = ?, base_url = ?, auth_header = ?, auth_value = ?, enabled = ?,
		    priority = ?, allow_private = ?, updated_at = ?
		WHERE id = ?
		RETURNING `+metadataProviderColumns,
		p.Name, p.BaseURL, metadataCredentialValue(p.AuthHeader), metadataCredentialValue(p.AuthValue),
		boolToInt(p.Enabled), p.Priority, boolToInt(p.AllowPrivate), dbTime(now), id))
	if err != nil {
		if isUniqueConstraint(err) {
			return MetadataProvider{}, ErrMetadataProviderNameTaken
		}
		return MetadataProvider{}, fmt.Errorf("store: 更新元数据源失败: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return MetadataProvider{}, fmt.Errorf("store: 提交元数据源更新失败: %w", err)
	}
	return provider, nil
}

func metadataCredentialValue(value *string) any {
	if !hasText(value) {
		return nil
	}
	return *value
}

// DeleteMetadataProvider 删除外部 provider。
func (s *Store) DeleteMetadataProvider(ctx context.Context, id string) error {
	result, err := s.db.ExecContext(ctx, `DELETE FROM metadata_providers WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("store: 删除元数据源失败: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("store: 读取元数据源删除结果失败: %w", err)
	}
	if affected != 1 {
		return ErrMetadataProviderNotFound
	}
	return nil
}

const metadataProviderColumns = `id, name, base_url, auth_header, auth_value,
	enabled, priority, allow_private, created_at, updated_at`

// MetadataProviderByID 读取单个外部 provider。
func (s *Store) MetadataProviderByID(ctx context.Context, id string) (MetadataProvider, error) {
	row := s.db.QueryRowContext(ctx, `SELECT `+metadataProviderColumns+` FROM metadata_providers WHERE id = ?`, id)
	provider, err := scanMetadataProvider(row)
	if errors.Is(err, sql.ErrNoRows) {
		return MetadataProvider{}, ErrMetadataProviderNotFound
	}
	if err != nil {
		return MetadataProvider{}, fmt.Errorf("store: 读取元数据源失败: %w", err)
	}
	return provider, nil
}

// ListMetadataProviders 按优先级返回全部外部 provider。
func (s *Store) ListMetadataProviders(ctx context.Context, enabledOnly bool) ([]MetadataProvider, error) {
	query := `SELECT ` + metadataProviderColumns + ` FROM metadata_providers`
	if enabledOnly {
		query += ` WHERE enabled = 1`
	}
	query += ` ORDER BY priority ASC, name ASC`
	rows, err := s.db.QueryContext(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("store: 查询元数据源失败: %w", err)
	}
	defer rows.Close()
	providers := make([]MetadataProvider, 0)
	for rows.Next() {
		provider, err := scanMetadataProvider(rows)
		if err != nil {
			return nil, fmt.Errorf("store: 读取元数据源失败: %w", err)
		}
		providers = append(providers, provider)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: 遍历元数据源失败: %w", err)
	}
	return providers, nil
}

type metadataProviderScanner interface {
	Scan(dest ...any) error
}

func scanMetadataProvider(row metadataProviderScanner) (MetadataProvider, error) {
	var provider MetadataProvider
	var authHeader, authValue sql.NullString
	var enabled, allowPrivate int
	var createdAt, updatedAt string
	if err := row.Scan(
		&provider.ID, &provider.Name, &provider.BaseURL, &authHeader, &authValue,
		&enabled, &provider.Priority, &allowPrivate, &createdAt, &updatedAt,
	); err != nil {
		return MetadataProvider{}, err
	}
	provider.AuthHeader = stringPtr(authHeader)
	provider.AuthValue = stringPtr(authValue)
	provider.Enabled = enabled == 1
	provider.AllowPrivate = allowPrivate == 1
	var err error
	if provider.CreatedAt, err = parseDBTime(createdAt); err != nil {
		return MetadataProvider{}, err
	}
	if provider.UpdatedAt, err = parseDBTime(updatedAt); err != nil {
		return MetadataProvider{}, err
	}
	return provider, nil
}

// GetMetadataFieldPriority 返回字段来源优先级；无记录时返回空 map。
func (s *Store) GetMetadataFieldPriority(ctx context.Context) (map[string][]string, error) {
	var raw string
	err := s.db.QueryRowContext(ctx, `SELECT value_json FROM metadata_field_priority WHERE id = 1`).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return map[string][]string{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("store: 读取元数据字段优先级失败: %w", err)
	}
	priority := map[string][]string{}
	if strings.TrimSpace(raw) == "" {
		return priority, nil
	}
	if err := json.Unmarshal([]byte(raw), &priority); err != nil {
		return nil, fmt.Errorf("store: 元数据字段优先级无效: %w", err)
	}
	return priority, nil
}

// PutMetadataFieldPriority 覆盖字段来源优先级。
func (s *Store) PutMetadataFieldPriority(ctx context.Context, priority map[string][]string) error {
	if priority == nil {
		priority = map[string][]string{}
	}
	raw, err := json.Marshal(priority)
	if err != nil {
		return fmt.Errorf("store: 序列化字段优先级失败: %w", err)
	}
	now := dbTime(s.nowUTC())
	_, err = s.db.ExecContext(ctx, `
		INSERT INTO metadata_field_priority (id, value_json, updated_at)
		VALUES (1, ?, ?)
		ON CONFLICT(id) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
		string(raw), now)
	if err != nil {
		return fmt.Errorf("store: 保存字段优先级失败: %w", err)
	}
	return nil
}

// GetMetadataCache 读取未过期的缓存条目；maxAge <= 0 表示不过期。
func (s *Store) GetMetadataCache(ctx context.Context, queryKey, source string, maxAge time.Duration) (MetadataCacheEntry, bool, error) {
	var entry MetadataCacheEntry
	var fetchedAt string
	err := s.db.QueryRowContext(ctx, `
		SELECT query_key, source, response_json, fetched_at
		FROM metadata_cache WHERE query_key = ? AND source = ?`, queryKey, source).
		Scan(&entry.QueryKey, &entry.Source, &entry.ResponseJSON, &fetchedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return MetadataCacheEntry{}, false, nil
	}
	if err != nil {
		return MetadataCacheEntry{}, false, fmt.Errorf("store: 读取元数据缓存失败: %w", err)
	}
	parsed, err := parseDBTime(fetchedAt)
	if err != nil {
		return MetadataCacheEntry{}, false, err
	}
	entry.FetchedAt = parsed
	if maxAge > 0 && s.nowUTC().Sub(parsed) > maxAge {
		return MetadataCacheEntry{}, false, nil
	}
	return entry, true, nil
}

// PutMetadataCache 写入或替换 provider 缓存。
func (s *Store) PutMetadataCache(ctx context.Context, queryKey, source, responseJSON string, fetchedAt time.Time) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO metadata_cache (query_key, source, response_json, fetched_at)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(query_key, source) DO UPDATE SET
			response_json = excluded.response_json,
			fetched_at = excluded.fetched_at`,
		queryKey, source, responseJSON, dbTime(fetchedAt))
	if err != nil {
		return fmt.Errorf("store: 写入元数据缓存失败: %w", err)
	}
	return nil
}

// PruneMetadataCache 删除超过保留期的缓存行，返回删除数量。
func (s *Store) PruneMetadataCache(ctx context.Context, maxAge time.Duration) (int64, error) {
	if maxAge <= 0 {
		return 0, nil
	}
	cutoff := dbTime(s.nowUTC().Add(-maxAge))
	result, err := s.db.ExecContext(ctx, `DELETE FROM metadata_cache WHERE fetched_at < ?`, cutoff)
	if err != nil {
		return 0, fmt.Errorf("store: 清理元数据缓存失败: %w", err)
	}
	return result.RowsAffected()
}

// MetadataCoverState 返回书籍当前索引版本与封面引用，供抓取封面时判定
// 是否已有封面、以及新封面应写入哪个版本目录。
type MetadataCoverState struct {
	BookID        string
	IndexVersion  int64
	CoverResource *string
	DisplayTitle  string
	Status        string
}

// MetadataCoverStateByBookID 读取封面写入所需的最小状态。
func (s *Store) MetadataCoverStateByBookID(ctx context.Context, bookID string) (MetadataCoverState, error) {
	var state MetadataCoverState
	err := s.db.QueryRowContext(ctx, `
		SELECT b.id, b.index_version, b.display_title, b.status, m.cover_resource_id
		FROM books b
		LEFT JOIN book_metadata m ON m.book_id = b.id
		WHERE b.id = ?`, bookID).
		Scan(&state.BookID, &state.IndexVersion, &state.DisplayTitle, &state.Status, &state.CoverResource)
	if errors.Is(err, sql.ErrNoRows) {
		return MetadataCoverState{}, ErrBookNotFound
	}
	if err != nil {
		return MetadataCoverState{}, fmt.Errorf("store: 读取封面状态失败: %w", err)
	}
	return state, nil
}

// MetadataFillable 返回当前可被在线元数据补写的字段集合。只读空字段判定，
// 供服务在抓取前决定是否值得请求，以及给前端展示“可补写字段”。
type MetadataFillable struct {
	Title       bool
	Subtitle    bool
	Authors     bool
	Publisher   bool
	PublishedAt bool
	Language    bool
	Identifier  bool
	Series      bool
	Cover       bool
}

// FillableMetadataByBookID 读取空字段判定。
func (s *Store) FillableMetadataByBookID(ctx context.Context, bookID string) (MetadataFillable, error) {
	var fillable MetadataFillable
	var title, subtitle, publisher, publishedAt, language, identifier, series sql.NullString
	var authorsJSON string
	var cover sql.NullString
	err := s.db.QueryRowContext(ctx, `
		SELECT m.title, m.subtitle, m.publisher, m.published_at, m.language,
			m.identifier, m.series, COALESCE(m.authors_json, '[]'), m.cover_resource_id
		FROM book_metadata m WHERE m.book_id = ?`, bookID).
		Scan(&title, &subtitle, &publisher, &publishedAt, &language, &identifier,
			&series, &authorsJSON, &cover)
	if errors.Is(err, sql.ErrNoRows) {
		return MetadataFillable{}, ErrBookNotFound
	}
	if err != nil {
		return MetadataFillable{}, fmt.Errorf("store: 读取可补写字段失败: %w", err)
	}
	authors, err := parseAuthors(authorsJSON)
	if err != nil {
		return MetadataFillable{}, err
	}
	fillable.Title = isBlankString(title)
	fillable.Subtitle = isBlankString(subtitle)
	fillable.Authors = len(authors) == 0
	fillable.Publisher = isBlankString(publisher)
	fillable.PublishedAt = isBlankString(publishedAt)
	fillable.Language = isBlankString(language)
	fillable.Identifier = isBlankString(identifier)
	fillable.Series = isBlankString(series)
	fillable.Cover = isBlankString(cover)
	return fillable, nil
}

// FillBookMetadata 只在未被手动锁定的目标字段为空时写入候选值，并在 info 有值时记录来源。
// 返回本事务实际补写的字段名称。
func (s *Store) FillBookMetadata(ctx context.Context, bookID string, fields MetadataFields, info MetadataFillInfo) ([]string, error) {
	if bookID == "" {
		return nil, ErrBookNotFound
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("store: 开始元数据补写事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var existing struct {
		Title       sql.NullString
		Subtitle    sql.NullString
		Publisher   sql.NullString
		PublishedAt sql.NullString
		Language    sql.NullString
		Identifier  sql.NullString
		Series      sql.NullString
		SeriesIndex sql.NullFloat64
		AuthorsJSON string
	}
	err = tx.QueryRowContext(ctx, `
		SELECT title, subtitle, publisher, published_at, language, identifier,
			series, series_index, COALESCE(authors_json, '[]')
		FROM book_metadata WHERE book_id = ?`, bookID).Scan(
		&existing.Title, &existing.Subtitle, &existing.Publisher, &existing.PublishedAt,
		&existing.Language, &existing.Identifier, &existing.Series, &existing.SeriesIndex,
		&existing.AuthorsJSON)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrBookNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("store: 读取现有元数据失败: %w", err)
	}

	updates := map[string]any{}
	if isBlankString(existing.Title) && hasText(fields.Title) {
		updates["title"] = strings.TrimSpace(*fields.Title)
	}
	if isBlankString(existing.Subtitle) && hasText(fields.Subtitle) {
		updates["subtitle"] = strings.TrimSpace(*fields.Subtitle)
	}
	if isBlankString(existing.Publisher) && hasText(fields.Publisher) {
		updates["publisher"] = strings.TrimSpace(*fields.Publisher)
	}
	if isBlankString(existing.PublishedAt) && hasText(fields.PublishedAt) {
		updates["published_at"] = strings.TrimSpace(*fields.PublishedAt)
	}
	if isBlankString(existing.Language) && hasText(fields.Language) {
		updates["language"] = strings.TrimSpace(*fields.Language)
	}
	if isBlankString(existing.Identifier) && hasText(fields.Identifier) {
		updates["identifier"] = strings.TrimSpace(*fields.Identifier)
	}
	if isBlankString(existing.Series) && hasText(fields.Series) {
		updates["series"] = strings.TrimSpace(*fields.Series)
	}
	if !existing.SeriesIndex.Valid && fields.SeriesIndex != nil {
		updates["series_index"] = *fields.SeriesIndex
	}
	if len(fields.Authors) > 0 {
		currentAuthors, err := parseAuthors(existing.AuthorsJSON)
		if err != nil {
			return nil, err
		}
		authors := normalizeMetadataAuthors(fields.Authors)
		if len(currentAuthors) == 0 && len(authors) > 0 {
			authorsJSON, err := json.Marshal(authors)
			if err != nil {
				return nil, fmt.Errorf("store: 序列化作者失败: %w", err)
			}
			updates["authors_json"] = string(authorsJSON)
		}
	}
	filled, err := metadataFieldsToFill(ctx, tx, bookID, updates)
	if err != nil {
		return nil, err
	}
	if len(updates) == 0 {
		// 即使没有字段变更，抓取时间也需要刷新，便于区分“未抓到”与“从未尝试”。
		if info.MetadataSource == "" && info.CoverSource == "" && info.FetchedAt.IsZero() {
			return nil, tx.Commit()
		}
	}
	now := dbTime(s.nowUTC())
	if info.MetadataSource != "" {
		updates["metadata_source"] = info.MetadataSource
	}
	if info.CoverSource != "" {
		updates["cover_source"] = info.CoverSource
	}
	if !info.FetchedAt.IsZero() {
		updates["metadata_fetched_at"] = dbTime(info.FetchedAt)
	}
	updates["updated_at"] = now

	if err := updateMetadataColumns(ctx, tx, bookID, updates); err != nil {
		return nil, err
	}
	if len(updates) > 1 {
		if _, err := tx.ExecContext(ctx, `UPDATE books SET updated_at = ? WHERE id = ?`, now, bookID); err != nil {
			return nil, fmt.Errorf("store: 更新书籍时间失败: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("store: 提交元数据补写事务失败: %w", err)
	}
	return filled, nil
}

// UpdateDisplayTitleIfNotUserSet 在用户未显式改名时更新显示书名；供索引阶段
// 用已知作者清洗文件名 fallback。
func (s *Store) UpdateDisplayTitleIfNotUserSet(ctx context.Context, bookID, title string) error {
	_, err := s.FillBookDisplayTitle(ctx, bookID, title)
	return err
}

// FillBookDisplayTitle 在用户未显式改名时把显示书名从文件名 fallback 更新为
// 抓取到的正式书名。返回是否实际更新。
func (s *Store) FillBookDisplayTitle(ctx context.Context, bookID, title string) (bool, error) {
	trimmed := strings.TrimSpace(title)
	if trimmed == "" {
		return false, nil
	}
	now := dbTime(s.nowUTC())
	result, err := s.db.ExecContext(ctx, `
		UPDATE books SET display_title = ?, updated_at = ?
		WHERE id = ? AND display_title_user_set = 0 AND display_title <> ?`, trimmed, now, bookID, trimmed)
	if err != nil {
		return false, fmt.Errorf("store: 更新显示书名失败: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("store: 读取显示书名更新结果失败: %w", err)
	}
	return affected == 1, nil
}

// SetBookCoverResource 仅在 cover_resource_id 仍为空时设置，避免覆盖已有封面。
// 返回是否写入成功。
func (s *Store) SetBookCoverResource(ctx context.Context, bookID, resourceID, coverSource string, fetchedAt time.Time) (bool, error) {
	now := dbTime(s.nowUTC())
	result, err := s.db.ExecContext(ctx, `
		UPDATE book_metadata
		SET cover_resource_id = ?, cover_source = ?, metadata_fetched_at = COALESCE(?, metadata_fetched_at),
		    updated_at = ?
		WHERE book_id = ? AND (cover_resource_id IS NULL OR trim(cover_resource_id) = '')`,
		resourceID, coverSource, nullableTimeValue(fetchedAt), now, bookID)
	if err != nil {
		return false, fmt.Errorf("store: 写入封面引用失败: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("store: 读取封面引用写入结果失败: %w", err)
	}
	return affected == 1, nil
}

// ReplaceBookCoverResource 显式替换已有封面；resourceID 带唯一后缀，供 DTO
// 生成新的封面地址以绕过浏览器缓存。返回是否写入成功。
func (s *Store) ReplaceBookCoverResource(ctx context.Context, bookID, resourceID, coverSource string, fetchedAt time.Time) (bool, error) {
	now := dbTime(s.nowUTC())
	result, err := s.db.ExecContext(ctx, `
		UPDATE book_metadata
		SET cover_resource_id = ?, cover_source = ?, metadata_fetched_at = COALESCE(?, metadata_fetched_at),
		    updated_at = ?
		WHERE book_id = ?`,
		resourceID, coverSource, nullableTimeValue(fetchedAt), now, bookID)
	if err != nil {
		return false, fmt.Errorf("store: 替换封面引用失败: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("store: 读取封面引用写入结果失败: %w", err)
	}
	return affected == 1, nil
}

// MetadataSnapshot 是元数据抓取与 apply 所需的当前值；字段为 nil 表示缺失。
type MetadataSnapshot struct {
	BookID       string
	DisplayTitle string
	// DisplayTitleUserSet 表示用户通过 PATCH 显式改过书名；为 true 时在线
	// 元数据不得改写 books.display_title。
	DisplayTitleUserSet bool
	Authors             []string
	Title               *string
	Subtitle            *string
	Language            *string
	Publisher           *string
	PublishedAt         *string
	Identifier          *string
	Series              *string
	SeriesIndex         *float64
	Status              string
	IndexVersion        int64
	CoverResourceID     *string
	MetadataSource      *string
	CoverSource         *string
	MetadataFetchedAt   *string
}

// GetMetadataSnapshot 读取补写判定与 DTO 展示所需字段。
func (s *Store) GetMetadataSnapshot(ctx context.Context, bookID string) (MetadataSnapshot, error) {
	var snapshot MetadataSnapshot
	var authorsJSON string
	var subtitle, language, publisher, publishedAt, identifier, series sql.NullString
	var seriesIndex sql.NullFloat64
	var cover, metadataSource, coverSource, fetchedAt sql.NullString
	var userSet int
	err := s.db.QueryRowContext(ctx, `
		SELECT b.id, b.display_title, b.status, b.index_version, b.display_title_user_set,
			COALESCE(m.authors_json, '[]'), m.title, m.subtitle, m.language,
			m.publisher, m.published_at, m.identifier, m.series, m.series_index,
			m.cover_resource_id, m.metadata_source, m.cover_source, m.metadata_fetched_at
		FROM books b
		LEFT JOIN book_metadata m ON m.book_id = b.id
		WHERE b.id = ?`, bookID).Scan(
		&snapshot.BookID, &snapshot.DisplayTitle, &snapshot.Status, &snapshot.IndexVersion, &userSet,
		&authorsJSON, &snapshot.Title, &subtitle, &language, &publisher, &publishedAt,
		&identifier, &series, &seriesIndex, &cover, &metadataSource, &coverSource, &fetchedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return MetadataSnapshot{}, ErrBookNotFound
	}
	if err != nil {
		return MetadataSnapshot{}, fmt.Errorf("store: 读取元数据快照失败: %w", err)
	}
	snapshot.DisplayTitleUserSet = userSet == 1
	if snapshot.Authors, err = parseAuthors(authorsJSON); err != nil {
		return MetadataSnapshot{}, err
	}
	snapshot.Subtitle = stringPtr(subtitle)
	snapshot.Language = stringPtr(language)
	snapshot.Publisher = stringPtr(publisher)
	snapshot.PublishedAt = stringPtr(publishedAt)
	snapshot.Identifier = stringPtr(identifier)
	snapshot.Series = stringPtr(series)
	if seriesIndex.Valid {
		value := seriesIndex.Float64
		snapshot.SeriesIndex = &value
	}
	snapshot.CoverResourceID = stringPtr(cover)
	snapshot.MetadataSource = stringPtr(metadataSource)
	snapshot.CoverSource = stringPtr(coverSource)
	snapshot.MetadataFetchedAt = stringPtr(fetchedAt)
	return snapshot, nil
}

func updateMetadataColumns(ctx context.Context, tx *sql.Tx, bookID string, updates map[string]any) error {
	// 列名全部来自本包白名单常量，不接受外部输入。
	assignments := make([]string, 0, len(updates))
	args := make([]any, 0, len(updates)+1)
	order := []string{
		"title", "subtitle", "description", "publisher", "published_at", "language", "identifier",
		"series", "series_index", "authors_json", "metadata_source", "cover_source",
		"metadata_fetched_at", "updated_at",
	}
	for _, column := range order {
		value, ok := updates[column]
		if !ok {
			continue
		}
		assignments = append(assignments, column+" = ?")
		args = append(args, value)
	}
	if len(assignments) == 0 {
		return nil
	}
	args = append(args, bookID)
	query := `UPDATE book_metadata SET ` + strings.Join(assignments, ", ") + ` WHERE book_id = ?`
	if _, err := tx.ExecContext(ctx, query, args...); err != nil {
		return fmt.Errorf("store: 更新元数据失败: %w", err)
	}
	return nil
}

func isBlankString(value sql.NullString) bool {
	return !value.Valid || strings.TrimSpace(value.String) == ""
}

func hasText(value *string) bool {
	return value != nil && strings.TrimSpace(*value) != ""
}

func normalizeMetadataAuthors(authors []string) []string {
	result := make([]string, 0, len(authors))
	seen := map[string]bool{}
	for _, author := range authors {
		trimmed := strings.TrimSpace(author)
		if trimmed == "" || seen[strings.ToLower(trimmed)] {
			continue
		}
		seen[strings.ToLower(trimmed)] = true
		result = append(result, trimmed)
	}
	return result
}

func boolToInt(value bool) int {
	if value {
		return 1
	}
	return 0
}

func nullableTimeValue(value time.Time) any {
	if value.IsZero() {
		return nil
	}
	return dbTime(value)
}

// isUniqueConstraint 识别 SQLite 唯一约束冲突，避免向上泄漏驱动错误文本。
func isUniqueConstraint(err error) bool {
	if err == nil {
		return false
	}
	return strings.Contains(strings.ToUpper(err.Error()), "UNIQUE CONSTRAINT FAILED")
}
