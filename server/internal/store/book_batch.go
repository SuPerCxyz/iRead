package store

import (
	"context"
	"errors"
	"time"
)

func (s *Store) BookTags(ctx context.Context, bookID string) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT DISTINCT tag FROM book_tags WHERE (?='' OR book_id=?) ORDER BY tag COLLATE NOCASE,tag", bookID, bookID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []string{}
	for rows.Next() {
		var tag string
		if err := rows.Scan(&tag); err != nil {
			return nil, err
		}
		result = append(result, tag)
	}
	return result, rows.Err()
}

func (s *Store) BatchBooks(ctx context.Context, ids []string, action, tag string, at time.Time) (int, error) {
	return s.BatchBooksInSeries(ctx, ids, action, tag, "", at)
}

var ErrSeriesConflict = errors.New("系列归属已变化")

func (s *Store) BatchBooksInSeries(ctx context.Context, ids []string, action, tag, series string, at time.Time) (int, error) {
	ids = dedupeIDs(ids)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	if series != "" {
		for _, id := range ids {
			var valid bool
			if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM book_metadata m JOIN active_books b ON b.id=m.book_id WHERE m.book_id=? AND trim(m.series)=?)`, id, series).Scan(&valid); err != nil {
				return 0, err
			}
			if !valid {
				return 0, ErrSeriesConflict
			}
		}
	} else if err = ensureBooksExistTx(ctx, tx, ids); err != nil {
		return 0, err
	}
	for _, id := range ids {
		switch action {
		case "trash":
			_, err = tx.ExecContext(ctx, "INSERT INTO book_trash(book_id,removed_at) VALUES(?,?) ON CONFLICT DO NOTHING", id, formatStoreTime(at))
		case "restore":
			_, err = tx.ExecContext(ctx, "DELETE FROM book_trash WHERE book_id=?", id)
		case "tag":
			_, err = tx.ExecContext(ctx, "INSERT INTO book_tags(book_id,tag) VALUES(?,?) ON CONFLICT DO NOTHING", id, tag)
		case "untag":
			_, err = tx.ExecContext(ctx, "DELETE FROM book_tags WHERE book_id=? AND tag=?", id, tag)
		case "favorite":
			_, err = tx.ExecContext(ctx, "INSERT INTO book_favorites(book_id) VALUES(?) ON CONFLICT DO NOTHING", id)
		case "unfavorite":
			_, err = tx.ExecContext(ctx, "DELETE FROM book_favorites WHERE book_id=?", id)
		case "finish", "unfinish":
			err = setManualState(ctx, tx, id, action == "finish", formatStoreTime(at))
		default:
			return 0, ErrReaderInvalidInput
		}
		if err != nil {
			return 0, err
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return len(ids), nil
}

func (s *Store) IsTrashed(ctx context.Context, id string) (bool, error) {
	var trashed bool
	err := s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM book_trash WHERE book_id=?)", id).Scan(&trashed)
	return trashed, err
}

type SeriesVolume struct {
	Status           string   `json:"status"`
	ExtractionStatus string   `json:"-"`
	BookID           string   `json:"bookId"`
	Title            string   `json:"title"`
	Format           string   `json:"format"`
	SeriesIndex      *float64 `json:"seriesIndex,omitempty"`
	Finished         bool     `json:"finished"`
	ProgressPercent  *float64 `json:"progressPercent,omitempty"`
	CoverResourceID  *string  `json:"-"`
	IndexVersion     int64    `json:"-"`
}

func (s *Store) SeriesDetail(ctx context.Context, name string) ([]SeriesVolume, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT b.status,coalesce(m.extraction_status,''),b.id,b.display_title,b.format,m.series_index,`+finishedExpr+`,
 CASE WHEN rp.file_version=f.sha256 THEN rp.progress_percent END,m.cover_resource_id,b.index_version`+bookSummaryFrom+`
 WHERE trim(m.series)=? AND NOT EXISTS(SELECT 1 FROM book_trash WHERE book_id=b.id)
 ORDER BY m.series_index IS NULL,m.series_index,b.display_title COLLATE NOCASE,b.id`, name)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []SeriesVolume{}
	for rows.Next() {
		var v SeriesVolume
		if err := rows.Scan(&v.Status, &v.ExtractionStatus, &v.BookID, &v.Title, &v.Format, &v.SeriesIndex, &v.Finished, &v.ProgressPercent, &v.CoverResourceID, &v.IndexVersion); err != nil {
			return nil, err
		}
		result = append(result, v)
	}
	return result, rows.Err()
}
