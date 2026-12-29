package store

import "context"

type ImportRecord struct{ Identity, BookID string }

func (s *Store) ImportIndex(ctx context.Context) (map[string]ImportRecord, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT path_digest,identity,book_id FROM import_index`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]ImportRecord{}
	for rows.Next() {
		var key string
		var item ImportRecord
		if err := rows.Scan(&key, &item.Identity, &item.BookID); err != nil {
			return nil, err
		}
		out[key] = item
	}
	return out, rows.Err()
}

func (s *Store) UpdateImportIndex(ctx context.Context, previous, next map[string]ImportRecord) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for key := range previous {
		if _, ok := next[key]; ok {
			continue
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM import_index WHERE path_digest=?", key); err != nil {
			return err
		}
	}
	for key, item := range next {
		if previous[key] == item {
			continue
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO import_index(path_digest,identity,book_id) VALUES(?,?,?)
 ON CONFLICT(path_digest) DO UPDATE SET identity=excluded.identity,book_id=excluded.book_id`,
			key, item.Identity, item.BookID); err != nil {
			return err
		}
	}
	return tx.Commit()
}
