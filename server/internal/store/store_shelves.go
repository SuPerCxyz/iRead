package store

// 阶段9书架：内置智能范围计数、手动收藏（多对多、可排序）、系列聚合。
// 智能范围规则以内置 SQL 为准；smart_scopes 表预留给后续自定义规则编辑器，
// 本期不与内置键混用。

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

var (
	// ErrCollectionNotFound 表示收藏不存在。
	ErrCollectionNotFound = errors.New("store: collection not found")
	// ErrCollectionInvalid 表示收藏字段未通过数据层校验。
	ErrCollectionInvalid = errors.New("store: invalid collection")
	// ErrCollectionNameConflict 表示同名收藏已存在。
	ErrCollectionNameConflict = errors.New("store: collection name conflict")
)

// 内置智能范围键；顺序即 GET /shelves 的 system 数组顺序。
const (
	ScopeReading         = "reading"
	ScopeUnread          = "unread"
	ScopeFinished        = "finished"
	ScopeRecent          = "recent"
	ScopeQuick           = "quick"
	ScopeMetadataMissing = "metadata_missing"
)

// BuiltinScopeLabel 返回范围中文标题；未知键返回空字符串。
func BuiltinScopeLabel(key string) string {
	switch key {
	case ScopeReading:
		return "在读"
	case ScopeUnread:
		return "未读"
	case ScopeFinished:
		return "已读完"
	case ScopeRecent:
		return "最近添加"
	case ScopeQuick:
		return "快速读完"
	case ScopeMetadataMissing:
		return "元数据待完善"
	default:
		return ""
	}
}

// BuiltinScopeValid 判断键是否为内置范围。
func BuiltinScopeValid(key string) bool {
	return BuiltinScopeLabel(key) != ""
}

// ShelfCounts 是书库各分类的实时数量。
type ShelfCounts struct {
	Reading         int64
	Unread          int64
	Finished        int64
	Recent          int64
	Quick           int64
	MetadataMissing int64
	Favorites       int64
}

// Collection 是 collections 的持久化投影。
type Collection struct {
	CollectionID string
	Name         string
	Description  *string
	Icon         *string
	Color        *string
	SortOrder    int64
	BookCount    int64
	CreatedAt    time.Time
	UpdatedAt    time.Time
}

// CreateCollectionParams 是新建收藏的输入。
type CreateCollectionParams struct {
	CollectionID string
	Name         string
	Description  *string
	Icon         *string
	Color        *string
	SortOrder    int64
	Now          time.Time
}

// UpdateCollectionParams 是 PATCH 收藏的稀疏输入；nil 表示不修改。
type UpdateCollectionParams struct {
	CollectionID string
	Name         *string
	Description  **string
	Icon         **string
	Color        **string
	SortOrder    *int64
	Now          time.Time
}

// SeriesSummary 是系列聚合项。
type SeriesSummary struct {
	Name    string
	Count   int64
	BookIDs []string
}

// AuthorSummary 是作者聚合项。
type AuthorSummary struct {
	Name  string
	Count int64
}

// CollectionBooksParams 是一次幂等批量调整收藏书籍的输入。
type CollectionBooksParams struct {
	Add    []string
	Remove []string
	Order  []string
	Now    time.Time
}

const collectionColumns = `c.collection_id, c.name, c.description, c.icon, c.color,
	c.sort_order, c.created_at, c.updated_at,
	(SELECT COUNT(*) FROM collection_books cb JOIN active_books usable ON usable.id=cb.book_id WHERE cb.collection_id = c.collection_id)`

func scanCollection(row rowScanner) (Collection, error) {
	var item Collection
	var description, icon, color sql.NullString
	var createdAt, updatedAt string
	if err := row.Scan(
		&item.CollectionID, &item.Name, &description, &icon, &color,
		&item.SortOrder, &createdAt, &updatedAt, &item.BookCount,
	); err != nil {
		return Collection{}, err
	}
	item.Description = stringPtr(description)
	item.Icon = stringPtr(icon)
	item.Color = stringPtr(color)
	var err error
	if item.CreatedAt, err = parseStoreTime(createdAt); err != nil {
		return Collection{}, err
	}
	if item.UpdatedAt, err = parseStoreTime(updatedAt); err != nil {
		return Collection{}, err
	}
	return item, nil
}

// ValidateCollectionName 执行与 SQLite CHECK 一致的名称校验。
func ValidateCollectionName(name string) (string, error) {
	trimmed := strings.TrimSpace(name)
	if utf8.RuneCountInString(trimmed) < 1 || utf8.RuneCountInString(trimmed) > 100 ||
		strings.ContainsRune(trimmed, 0) {
		return "", ErrCollectionInvalid
	}
	return trimmed, nil
}

func validateOptionalText(value *string, limit int) error {
	if value == nil {
		return nil
	}
	if utf8.RuneCountInString(*value) > limit || strings.ContainsRune(*value, 0) {
		return ErrCollectionInvalid
	}
	return nil
}

// normalizeOptionalText 把空/纯空白文本收敛为 NULL，便于 PATCH 用空串清除字段。
func normalizeOptionalText(value *string) *string {
	if value == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*value)
	if trimmed == "" {
		return nil
	}
	copied := trimmed
	return &copied
}

// CreateCollection 新建收藏；同一库内允许重名，不做隐式唯一约束。
func (s *Store) CreateCollection(ctx context.Context, p CreateCollectionParams) (Collection, error) {
	name, err := ValidateCollectionName(p.Name)
	if err != nil || !validStoreID(p.CollectionID) {
		return Collection{}, ErrCollectionInvalid
	}
	if err := validateOptionalText(p.Description, 1000); err != nil {
		return Collection{}, err
	}
	if err := validateOptionalText(p.Icon, 100); err != nil {
		return Collection{}, err
	}
	if err := validateOptionalText(p.Color, 32); err != nil {
		return Collection{}, err
	}
	now := formatStoreTime(p.Now)
	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO collections (
			collection_id, name, description, icon, color, sort_order,
			created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		p.CollectionID, name, nullableStringValue(normalizeOptionalText(p.Description)),
		nullableStringValue(normalizeOptionalText(p.Icon)),
		nullableStringValue(normalizeOptionalText(p.Color)),
		p.SortOrder, now, now); err != nil {
		return Collection{}, fmt.Errorf("store: 创建收藏失败: %w", err)
	}
	return s.GetCollection(ctx, p.CollectionID)
}

// GetCollection 读取收藏及其书籍数；不存在返回 ErrCollectionNotFound。
func (s *Store) GetCollection(ctx context.Context, collectionID string) (Collection, error) {
	if !validStoreID(collectionID) {
		return Collection{}, ErrCollectionNotFound
	}
	item, err := scanCollection(s.db.QueryRowContext(ctx,
		`SELECT `+collectionColumns+` FROM collections c WHERE c.collection_id = ?`,
		collectionID))
	if errors.Is(err, sql.ErrNoRows) {
		return Collection{}, ErrCollectionNotFound
	}
	if err != nil {
		return Collection{}, fmt.Errorf("store: 读取收藏失败: %w", err)
	}
	return item, nil
}

// ListCollections 按 sort_order、创建时间返回全部收藏。
func (s *Store) ListCollections(ctx context.Context) ([]Collection, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+collectionColumns+`
		FROM collections c
		ORDER BY c.sort_order ASC, c.created_at ASC, c.collection_id ASC`)
	if err != nil {
		return nil, fmt.Errorf("store: 查询收藏失败: %w", err)
	}
	defer rows.Close()
	items := make([]Collection, 0)
	for rows.Next() {
		item, scanErr := scanCollection(rows)
		if scanErr != nil {
			return nil, fmt.Errorf("store: 读取收藏行失败: %w", scanErr)
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: 遍历收藏失败: %w", err)
	}
	return items, nil
}

// UpdateCollection 按稀疏字段更新收藏；nil 字段保持原值。
func (s *Store) UpdateCollection(ctx context.Context, p UpdateCollectionParams) (Collection, error) {
	if !validStoreID(p.CollectionID) {
		return Collection{}, ErrCollectionNotFound
	}
	assignments := make([]string, 0, 5)
	args := make([]any, 0, 6)
	if p.Name != nil {
		name, err := ValidateCollectionName(*p.Name)
		if err != nil {
			return Collection{}, err
		}
		assignments = append(assignments, "name = ?")
		args = append(args, name)
	}
	if p.Description != nil {
		if err := validateOptionalText(*p.Description, 1000); err != nil {
			return Collection{}, err
		}
		assignments = append(assignments, "description = ?")
		args = append(args, nullableStringValue(normalizeOptionalText(*p.Description)))
	}
	if p.Icon != nil {
		if err := validateOptionalText(*p.Icon, 100); err != nil {
			return Collection{}, err
		}
		assignments = append(assignments, "icon = ?")
		args = append(args, nullableStringValue(normalizeOptionalText(*p.Icon)))
	}
	if p.Color != nil {
		if err := validateOptionalText(*p.Color, 32); err != nil {
			return Collection{}, err
		}
		assignments = append(assignments, "color = ?")
		args = append(args, nullableStringValue(normalizeOptionalText(*p.Color)))
	}
	if p.SortOrder != nil {
		assignments = append(assignments, "sort_order = ?")
		args = append(args, *p.SortOrder)
	}
	if len(assignments) == 0 {
		return s.GetCollection(ctx, p.CollectionID)
	}
	assignments = append(assignments, "updated_at = ?")
	args = append(args, formatStoreTime(p.Now), p.CollectionID)
	result, err := s.db.ExecContext(ctx,
		`UPDATE collections SET `+strings.Join(assignments, ", ")+` WHERE collection_id = ?`, args...)
	if err != nil {
		return Collection{}, fmt.Errorf("store: 更新收藏失败: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return Collection{}, fmt.Errorf("store: 读取收藏更新结果失败: %w", err)
	}
	if affected == 0 {
		return Collection{}, ErrCollectionNotFound
	}
	return s.GetCollection(ctx, p.CollectionID)
}

// DeleteCollection 删除收藏；关联行由外键级联删除，书籍本身不受影响。
func (s *Store) DeleteCollection(ctx context.Context, collectionID string) error {
	if !validStoreID(collectionID) {
		return ErrCollectionNotFound
	}
	result, err := s.db.ExecContext(ctx, `DELETE FROM collections WHERE collection_id = ?`, collectionID)
	if err != nil {
		return fmt.Errorf("store: 删除收藏失败: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("store: 读取收藏删除结果失败: %w", err)
	}
	if affected == 0 {
		return ErrCollectionNotFound
	}
	return nil
}

// CollectionBookIDs 返回收藏内按 position 排序的书籍 ID。
func (s *Store) CollectionBookIDs(ctx context.Context, collectionID string) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT book_id FROM collection_books
		WHERE collection_id = ?
		ORDER BY position ASC, added_at ASC, book_id ASC`, collectionID)
	if err != nil {
		return nil, fmt.Errorf("store: 查询收藏书籍失败: %w", err)
	}
	defer rows.Close()
	ids := make([]string, 0)
	for rows.Next() {
		var bookID string
		if err := rows.Scan(&bookID); err != nil {
			return nil, fmt.Errorf("store: 读取收藏书籍失败: %w", err)
		}
		ids = append(ids, bookID)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: 遍历收藏书籍失败: %w", err)
	}
	return ids, nil
}

// UpdateCollectionBooks 在单事务内执行 add/remove/order，全部幂等。
// 任何未知书籍或未知收藏都会整体回滚并返回明确错误。
func (s *Store) UpdateCollectionBooks(ctx context.Context, collectionID string, p CollectionBooksParams) ([]string, error) {
	if !validStoreID(collectionID) {
		return nil, ErrCollectionNotFound
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("store: 开始收藏书籍事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var one int
	err = tx.QueryRowContext(ctx, `SELECT 1 FROM collections WHERE collection_id = ?`, collectionID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrCollectionNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("store: 检查收藏失败: %w", err)
	}

	add := dedupeIDs(p.Add)
	remove := dedupeIDs(p.Remove)
	order := dedupeIDs(p.Order)
	for _, bookID := range append(append(append([]string{}, add...), remove...), order...) {
		if !validStoreID(bookID) {
			return nil, ErrBookNotFound
		}
	}
	if len(add) > 0 {
		if err := ensureBooksExistTx(ctx, tx, add); err != nil {
			return nil, err
		}
	}
	now := formatStoreTime(p.Now)
	for _, bookID := range add {
		// 已存在时保留原 position，避免重复添加打乱手工排序。
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO collection_books (collection_id, book_id, position, added_at)
			VALUES (
				?, ?, COALESCE((SELECT MAX(position) + 1 FROM collection_books WHERE collection_id = ?), 0), ?
			)
			ON CONFLICT(collection_id, book_id) DO NOTHING`,
			collectionID, bookID, collectionID, now); err != nil {
			return nil, fmt.Errorf("store: 添加收藏书籍失败: %w", err)
		}
	}
	for _, bookID := range remove {
		if _, err := tx.ExecContext(ctx, `
			DELETE FROM collection_books WHERE collection_id = ? AND book_id = ?`,
			collectionID, bookID); err != nil {
			return nil, fmt.Errorf("store: 移除收藏书籍失败: %w", err)
		}
	}
	for position, bookID := range order {
		if _, err := tx.ExecContext(ctx, `
			UPDATE collection_books SET position = ?
			WHERE collection_id = ? AND book_id = ?`,
			position, collectionID, bookID); err != nil {
			return nil, fmt.Errorf("store: 调整收藏书籍顺序失败: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("store: 提交收藏书籍事务失败: %w", err)
	}
	return s.CollectionBookIDs(ctx, collectionID)
}

func dedupeIDs(ids []string) []string {
	result := make([]string, 0, len(ids))
	seen := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		result = append(result, id)
	}
	return result
}

func ensureBooksExistTx(ctx context.Context, tx *sql.Tx, ids []string) error {
	for _, bookID := range ids {
		var one int
		err := tx.QueryRowContext(ctx, `SELECT 1 FROM books WHERE id = ?`, bookID).Scan(&one)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrBookNotFound
		}
		if err != nil {
			return fmt.Errorf("store: 检查收藏书籍失败: %w", err)
		}
	}
	return nil
}

// BookCollections 返回某本书所属收藏，按收藏排序返回。
func (s *Store) BookCollections(ctx context.Context, bookID string) ([]Collection, error) {
	if !validStoreID(bookID) {
		return nil, ErrBookNotFound
	}
	exists, err := s.BookExists(ctx, bookID)
	if err != nil {
		return nil, err
	}
	if !exists {
		return nil, ErrBookNotFound
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT `+collectionColumns+`
		FROM collections c
		JOIN collection_books cb ON cb.collection_id = c.collection_id
		WHERE cb.book_id = ?
		ORDER BY c.sort_order ASC, c.created_at ASC, c.collection_id ASC`, bookID)
	if err != nil {
		return nil, fmt.Errorf("store: 查询书籍收藏失败: %w", err)
	}
	defer rows.Close()
	items := make([]Collection, 0)
	for rows.Next() {
		item, scanErr := scanCollection(rows)
		if scanErr != nil {
			return nil, fmt.Errorf("store: 读取书籍收藏行失败: %w", scanErr)
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: 遍历书籍收藏失败: %w", err)
	}
	return items, nil
}

// ReplaceBookCollections 用给定收藏集合替换某本书的归属；只增删差异，
// 已有归属的 position 保持不变，重复调用幂等。
func (s *Store) ReplaceBookCollections(ctx context.Context, bookID string, collectionIDs []string, now time.Time) ([]Collection, error) {
	if !validStoreID(bookID) {
		return nil, ErrBookNotFound
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("store: 开始书籍收藏事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var one int
	err = tx.QueryRowContext(ctx, `SELECT 1 FROM books WHERE id = ?`, bookID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrBookNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("store: 检查书籍失败: %w", err)
	}
	unique := dedupeIDs(collectionIDs)
	nowValue := formatStoreTime(now)
	target := make(map[string]struct{}, len(unique))
	for _, collectionID := range unique {
		if !validStoreID(collectionID) {
			return nil, ErrCollectionNotFound
		}
		err := tx.QueryRowContext(ctx, `SELECT 1 FROM collections WHERE collection_id = ?`, collectionID).Scan(&one)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrCollectionNotFound
		}
		if err != nil {
			return nil, fmt.Errorf("store: 检查收藏失败: %w", err)
		}
		target[collectionID] = struct{}{}
	}

	rows, err := tx.QueryContext(ctx, `SELECT collection_id FROM collection_books WHERE book_id = ?`, bookID)
	if err != nil {
		return nil, fmt.Errorf("store: 读取书籍收藏失败: %w", err)
	}
	current := make([]string, 0)
	for rows.Next() {
		var collectionID string
		if err := rows.Scan(&collectionID); err != nil {
			_ = rows.Close()
			return nil, fmt.Errorf("store: 读取书籍收藏行失败: %w", err)
		}
		current = append(current, collectionID)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, fmt.Errorf("store: 遍历书籍收藏失败: %w", err)
	}
	if err := rows.Close(); err != nil {
		return nil, fmt.Errorf("store: 关闭书籍收藏结果失败: %w", err)
	}

	for _, collectionID := range current {
		if _, keep := target[collectionID]; keep {
			continue
		}
		if _, err := tx.ExecContext(ctx, `
			DELETE FROM collection_books WHERE book_id = ? AND collection_id = ?`,
			bookID, collectionID); err != nil {
			return nil, fmt.Errorf("store: 移除书籍收藏失败: %w", err)
		}
	}
	existing := make(map[string]struct{}, len(current))
	for _, collectionID := range current {
		existing[collectionID] = struct{}{}
	}
	for _, collectionID := range unique {
		if _, keep := existing[collectionID]; keep {
			continue
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO collection_books (collection_id, book_id, position, added_at)
			VALUES (
				?, ?, COALESCE((SELECT MAX(position) + 1 FROM collection_books WHERE collection_id = ?), 0), ?
			)`, collectionID, bookID, collectionID, nowValue); err != nil {
			return nil, fmt.Errorf("store: 写入书籍收藏失败: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("store: 提交书籍收藏事务失败: %w", err)
	}
	return s.BookCollections(ctx, bookID)
}

const quickScopeMaxPages int64 = 300
const quickScopeMaxBytes int64 = 5 << 20
const recentScopeDays = 30

// ReadingStateValid reports whether the book list supports the given read state.
func ReadingStateValid(state string) bool {
	return readingStateFilter(state) != ""
}

func readingStateFilter(state string) string {
	switch state {
	case ScopeReading:
		return " AND (rp.progress_percent > 0 OR " + restartedExpr + ") AND NOT " + finishedExpr
	case ScopeUnread:
		return " AND (rp.book_id IS NULL OR rp.progress_percent = 0) AND NOT " + restartedExpr + " AND NOT " + finishedExpr
	case ScopeFinished:
		return " AND " + finishedExpr
	default:
		return ""
	}
}

// scopeFilter 返回内置范围的 WHERE 片段；未知键返回 false。
// 所有片段只依赖 b/f/m/rp 别名，便于与既有书库筛选组合。
func scopeFilter(scope string, now time.Time) (string, []any, bool) {
	if where := readingStateFilter(scope); where != "" {
		return where, nil, true
	}
	switch scope {
	case ScopeRecent:
		cutoff := now.UTC().AddDate(0, 0, -recentScopeDays)
		return " AND b.created_at >= ?", []any{formatStoreTime(cutoff)}, true
	case ScopeQuick:
		return ` AND (
			(m.page_count IS NOT NULL AND m.page_count > 0 AND m.page_count <= ?)
			OR ((m.page_count IS NULL OR m.page_count = 0) AND f.byte_size < ?))`,
			[]any{quickScopeMaxPages, quickScopeMaxBytes}, true
	case ScopeMetadataMissing:
		return ` AND (
			m.cover_resource_id IS NULL OR m.cover_resource_id = ''
			OR m.authors_json IS NULL OR m.authors_json = '' OR m.authors_json = '[]'
			OR m.series IS NULL OR trim(m.series) = '')`, nil, true
	default:
		return "", nil, false
	}
}

// shelfBaseFrom 是所有内置范围共用的联表来源，保持与 ListBooks 一致的可见书籍集合。
const shelfBaseFrom = `
	FROM active_books b
	JOIN book_files f ON f.book_id = b.id
	LEFT JOIN book_metadata m ON m.book_id = b.id
	LEFT JOIN reading_progress rp ON rp.book_id = b.id`

// CountScope 统计单个内置范围的书籍数；未知键返回 ErrCollectionInvalid。
func (s *Store) CountScope(ctx context.Context, scope string, now time.Time) (int64, error) {
	where, args, ok := scopeFilter(scope, now)
	if !ok {
		return 0, ErrCollectionInvalid
	}
	var value int64
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*)`+shelfBaseFrom+` WHERE 1 = 1`+where, args...).Scan(&value); err != nil {
		return 0, fmt.Errorf("store: 统计智能范围 %s 失败: %w", scope, err)
	}
	return value, nil
}

// ShelfCounts 统计六类内置范围数量；时间相关范围以 now 为基准。
func (s *Store) ShelfCounts(ctx context.Context, now time.Time) (ShelfCounts, error) {
	count := func(scope string) (int64, error) {
		return s.CountScope(ctx, scope, now)
	}
	counts := ShelfCounts{}
	var err error
	if counts.Reading, err = count(ScopeReading); err != nil {
		return ShelfCounts{}, err
	}
	if counts.Unread, err = count(ScopeUnread); err != nil {
		return ShelfCounts{}, err
	}
	if counts.Finished, err = count(ScopeFinished); err != nil {
		return ShelfCounts{}, err
	}
	if counts.Recent, err = count(ScopeRecent); err != nil {
		return ShelfCounts{}, err
	}
	if counts.Quick, err = count(ScopeQuick); err != nil {
		return ShelfCounts{}, err
	}
	if counts.MetadataMissing, err = count(ScopeMetadataMissing); err != nil {
		return ShelfCounts{}, err
	}
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM book_favorites bf
		JOIN book_files f ON f.book_id = bf.book_id JOIN active_books b ON b.id=bf.book_id`).Scan(&counts.Favorites); err != nil {
		return ShelfCounts{}, fmt.Errorf("store: 统计收藏书籍失败: %w", err)
	}
	return counts, nil
}

// ListSeries 按系列聚合书籍数与最近添加时间；空系列名不进入结果。
func (s *Store) ListSeries(ctx context.Context) ([]SeriesSummary, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT trim(m.series) AS series_name, COUNT(*), MAX(b.created_at)
		FROM book_metadata m
		JOIN active_books b ON b.id = m.book_id
		WHERE m.series IS NOT NULL AND trim(m.series) <> ''
		GROUP BY series_name
		ORDER BY series_name COLLATE NOCASE ASC`)
	if err != nil {
		return nil, fmt.Errorf("store: 查询系列失败: %w", err)
	}
	defer rows.Close()
	items := make([]SeriesSummary, 0)
	for rows.Next() {
		var item SeriesSummary
		var latest string
		if err := rows.Scan(&item.Name, &item.Count, &latest); err != nil {
			return nil, fmt.Errorf("store: 读取系列行失败: %w", err)
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: 遍历系列失败: %w", err)
	}
	return items, nil
}

// ListAuthors 按作者聚合；authors_json 为数组，使用 json_each 展开。
func (s *Store) ListAuthors(ctx context.Context) ([]AuthorSummary, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT trim(author.value) AS author_name, COUNT(*)
		FROM book_metadata m
		JOIN active_books b ON b.id = m.book_id,
		     json_each(CASE WHEN json_valid(m.authors_json) THEN m.authors_json ELSE '[]' END) AS author
		WHERE trim(author.value) <> ''
		GROUP BY author_name
		ORDER BY author_name COLLATE NOCASE ASC`)
	if err != nil {
		return nil, fmt.Errorf("store: 查询作者失败: %w", err)
	}
	defer rows.Close()
	items := make([]AuthorSummary, 0)
	for rows.Next() {
		var item AuthorSummary
		if err := rows.Scan(&item.Name, &item.Count); err != nil {
			return nil, fmt.Errorf("store: 读取作者行失败: %w", err)
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: 遍历作者失败: %w", err)
	}
	return items, nil
}
