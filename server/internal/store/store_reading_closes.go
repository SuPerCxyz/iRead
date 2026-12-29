package store

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

type RecentReadingBook struct {
	BookSummary
	Subtitle         *string
	ExtractionStatus string
	LastClosedAt     *time.Time
	LatestActivityAt time.Time
}

// RecentReadingBooks 只返回有真实活动的可读书，顺序不影响书库排序。
func (s *Store) RecentReadingBooks(ctx context.Context) ([]RecentReadingBook, error) {
	// 两张表由 formatStoreTime 固定 UTC 小数位，按文本比较仍保留完整时间精度。
	rows, err := s.db.QueryContext(ctx, `SELECT `+bookSummaryColumns+`, m.subtitle,
		COALESCE(m.extraction_status, ''), rc.closed_at`+bookSummaryFrom+`
		LEFT JOIN reading_closes rc ON rc.book_id = b.id
		WHERE NOT EXISTS(SELECT 1 FROM book_trash WHERE book_id=b.id) AND (rp.book_id IS NOT NULL OR (rc.book_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM reading_resets WHERE book_id=b.id)))
		  AND b.status = 'ready' AND b.format IN ('epub', 'pdf', 'cbz', 'cbr','mobi','azw3','fb2','fb2.zip')
		  AND (b.format <> 'pdf' OR COALESCE(m.extraction_status, '') <> 'unsupported')
		ORDER BY MAX(COALESCE(rp.updated_at, ''), COALESCE(rc.closed_at, '')) DESC, b.id DESC
		LIMIT 3`)
	if err != nil {
		return nil, fmt.Errorf("store: 查询最近阅读失败: %w", err)
	}
	defer rows.Close()

	books := make([]RecentReadingBook, 0, 3)
	for rows.Next() {
		var book RecentReadingBook
		var subtitle, lastClosedAt sql.NullString
		book.BookSummary, err = scanBookSummary(rows, &subtitle, &book.ExtractionStatus, &lastClosedAt)
		if err != nil {
			return nil, err
		}
		book.Subtitle = stringPtr(subtitle)
		if book.ProgressUpdatedAt != nil {
			book.LatestActivityAt = *book.ProgressUpdatedAt
		}
		if lastClosedAt.Valid {
			closedAt, err := parseDBTime(lastClosedAt.String)
			if err != nil {
				return nil, err
			}
			book.LastClosedAt = &closedAt
			if closedAt.After(book.LatestActivityAt) {
				book.LatestActivityAt = closedAt
			}
		}
		books = append(books, book)
	}
	return books, rows.Err()
}

// RecordReadingClose 保留最新事件时刻，重放无需改变当前书籍或进度状态。
func (s *Store) RecordReadingClose(ctx context.Context, bookID string, closedAt time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("store: 开启关闭记录事务失败: %w", err)
	}
	defer tx.Rollback()

	exists, err := readerBookExists(ctx, tx, bookID)
	if err != nil {
		return err
	}
	if !exists {
		return ErrBookNotFound
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO reading_closes (book_id, closed_at) VALUES (?, ?)
		ON CONFLICT (book_id) DO UPDATE SET closed_at = excluded.closed_at
		WHERE excluded.closed_at > reading_closes.closed_at`, bookID, formatStoreTime(closedAt)); err != nil {
		return fmt.Errorf("store: 保存最近关闭失败: %w", err)
	}
	return tx.Commit()
}
