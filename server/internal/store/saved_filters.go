package store

import "context"

type SavedFilter struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Params string `json:"params"`
}

func (s *Store) SaveFilter(ctx context.Context, name, params string) error {
	result, err := s.db.ExecContext(ctx, `INSERT INTO saved_filters(name,params) SELECT ?,?
 WHERE (SELECT count(*) FROM saved_filters)<500 OR EXISTS(SELECT 1 FROM saved_filters WHERE name=? AND params=?)
 ON CONFLICT(name,params) DO UPDATE SET name=excluded.name`, name, params, name, params)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return ErrReaderInvalidInput
	}
	return err
}
func (s *Store) RemoveFilter(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, "DELETE FROM saved_filters WHERE id=?", id)
	return err
}
func (s *Store) SavedFilters(ctx context.Context) ([]SavedFilter, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT id,name,params FROM saved_filters ORDER BY rowid DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []SavedFilter{}
	for rows.Next() {
		var item SavedFilter
		if err := rows.Scan(&item.ID, &item.Name, &item.Params); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}
