package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

type KoboChange struct {
	BookID           string
	Seq              int64
	Removed, Changed bool
}

// KoboChanges 仅为曾配送到该设备的书返回撤下标识，私密书不暴露书名和内容。
func (s *Store) KoboChanges(ctx context.Context, device string, after int64) ([]KoboChange, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(ctx, `WITH changes AS (
 SELECT c.seq,c.book_id,d.first_seq,(b.status<>'ready' OR p.book_id IS NOT NULL OR t.book_id IS NOT NULL) removed
 FROM kobo_changes c JOIN books b ON b.id=c.book_id
 LEFT JOIN private_books p ON p.book_id=b.id LEFT JOIN book_trash t ON t.book_id=b.id
 LEFT JOIN kobo_deliveries d ON d.book_id=b.id AND d.device_id=?
 WHERE c.seq>? AND b.format='epub')
 SELECT seq,book_id,removed,coalesce(first_seq<=?,0)
 FROM changes WHERE NOT removed OR first_seq IS NOT NULL ORDER BY seq LIMIT 101`, device, after, after)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	var items []KoboChange
	for rows.Next() {
		var c KoboChange
		if err := rows.Scan(&c.Seq, &c.BookID, &c.Removed, &c.Changed); err != nil {
			return nil, false, err
		}
		items = append(items, c)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	more := len(items) > 100
	if more {
		items = items[:100]
	}
	for _, item := range items {
		if item.Removed || item.Changed {
			continue
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO kobo_deliveries(device_id,book_id,first_seq) VALUES(?,?,?) ON CONFLICT DO NOTHING`, device, item.BookID, item.Seq)
		if err != nil {
			return nil, false, err
		}
	}
	return items, more, tx.Commit()
}

func (s *Store) KoboState(ctx context.Context, book string) (json.RawMessage, error) {
	var body []byte
	err := s.db.QueryRowContext(ctx, "SELECT state FROM kobo_states WHERE book_id=?", book).Scan(&body)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return body, err
}

func (s *Store) SaveKoboState(ctx context.Context, device, book string, data []byte) error {
	result, err := s.db.ExecContext(ctx, `INSERT INTO kobo_states(device_id,book_id,state)
 SELECT d.id,b.id,? FROM reading_devices d JOIN active_books b ON b.id=? AND b.status='ready' AND b.format='epub'
 WHERE d.id=? AND d.kind='kobo-sync' AND (SELECT offline FROM content_privacy WHERE singleton=1)=0
 AND NOT EXISTS(SELECT 1 FROM private_books WHERE book_id=b.id)
 ON CONFLICT(book_id) DO UPDATE SET state=excluded.state,device_id=excluded.device_id`, string(data), book, device)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrBookNotFound
	}
	return nil
}
