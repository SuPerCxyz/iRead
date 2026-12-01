package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
)

var manualMetadataColumns = [...]struct{ field, column string }{
	{"subtitle", "subtitle"},
	{"description", "description"},
	{"authors", "authors_json"},
	{"publisher", "publisher"},
	{"publishedAt", "published_at"},
	{"language", "language"},
	{"identifier", "identifier"},
	{"series", "series"},
	{"seriesIndex", "series_index"},
}

// SetManualBookMetadata 写入明确提供的元数据，并将其标记为手动值，包括主动清空。
func (s *Store) SetManualBookMetadata(ctx context.Context, bookID string, fields map[string]any) ([]string, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("store: 开始手动元数据事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	now := dbTime(s.nowUTC())
	result, err := tx.ExecContext(ctx, `UPDATE books SET updated_at = ? WHERE id = ?`, now, bookID)
	if err != nil {
		return nil, fmt.Errorf("store: 更新书籍时间失败: %w", err)
	}
	count, err := result.RowsAffected()
	if err != nil {
		return nil, fmt.Errorf("store: 确认书籍更新失败: %w", err)
	}
	if count == 0 {
		return nil, ErrBookNotFound
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO book_metadata (book_id, index_version, extraction_status, updated_at)
		SELECT id, index_version, 'pending', ? FROM books WHERE id = ?
		ON CONFLICT(book_id) DO NOTHING`, now, bookID); err != nil {
		return nil, fmt.Errorf("store: 准备书籍元数据失败: %w", err)
	}

	updates := map[string]any{"updated_at": now}
	updatedFields := make([]string, 0, len(fields))
	for _, mapping := range manualMetadataColumns {
		value, supplied := fields[mapping.field]
		if !supplied {
			continue
		}
		if mapping.field == "authors" {
			authorsJSON, err := json.Marshal(value)
			if err != nil {
				return nil, fmt.Errorf("store: 序列化手动作者失败: %w", err)
			}
			value = string(authorsJSON)
		}
		updates[mapping.column] = value
		updatedFields = append(updatedFields, mapping.field)
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO book_manual_metadata_fields (book_id, field) VALUES (?, ?)
			ON CONFLICT(book_id, field) DO NOTHING`, bookID, mapping.field); err != nil {
			return nil, fmt.Errorf("store: 保存手动元数据标记失败: %w", err)
		}
	}
	if len(updatedFields) != len(fields) || len(updatedFields) == 0 {
		return nil, fmt.Errorf("store: 手动元数据字段无效")
	}
	if err := updateMetadataColumns(ctx, tx, bookID, updates); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("store: 提交手动元数据事务失败: %w", err)
	}
	return updatedFields, nil
}

func metadataFieldsToFill(ctx context.Context, tx *sql.Tx, bookID string, updates map[string]any) ([]string, error) {
	if len(updates) == 0 {
		return nil, nil
	}
	rows, err := tx.QueryContext(ctx, `SELECT field FROM book_manual_metadata_fields WHERE book_id = ?`, bookID)
	if err != nil {
		return nil, fmt.Errorf("store: 读取手动元数据标记失败: %w", err)
	}
	defer rows.Close()
	protected := make(map[string]bool)
	for rows.Next() {
		var field string
		if err := rows.Scan(&field); err != nil {
			return nil, fmt.Errorf("store: 解析手动元数据标记失败: %w", err)
		}
		protected[field] = true
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: 读取手动元数据标记失败: %w", err)
	}

	filled := make([]string, 0, len(updates))
	if _, ok := updates["title"]; ok {
		filled = append(filled, "title")
	}
	for _, mapping := range manualMetadataColumns {
		if protected[mapping.field] {
			delete(updates, mapping.column)
		} else if _, ok := updates[mapping.column]; ok {
			filled = append(filled, mapping.field)
		}
	}
	return filled, nil
}
