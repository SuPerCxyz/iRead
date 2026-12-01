package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

type ChapterFavorite struct {
	ID          int64           `json:"id"`
	BookID      string          `json:"bookId"`
	BookTitle   string          `json:"bookTitle"`
	FileVersion string          `json:"fileVersion"`
	Available   bool            `json:"available"`
	Source      string          `json:"source"`
	Path        []int           `json:"path"`
	Titles      []string        `json:"titles"`
	Locator     json.RawMessage `json:"locator"`
	Saved       bool            `json:"saved"`
	Note        string          `json:"note,omitempty"`
}

type ReadingEntry struct {
	Kind      string             `json:"kind"`
	Selection *ReadingAnnotation `json:"selection,omitempty"`
	Chapter   *ChapterFavorite   `json:"chapter,omitempty"`
}

type ChapterFavoriteKey struct {
	ID     int64  `json:"id"`
	Source string `json:"source"`
	Path   []int  `json:"path"`
}

const chapterProjection = `
	SELECT c.id, c.book_id, b.display_title, c.file_version, c.file_version = f.sha256,
		c.source, c.node_path, c.titles, c.locator, c.saved, c.note
	FROM reading_chapter_favorites c JOIN books b ON b.id = c.book_id
	JOIN book_files f ON f.book_id = b.id`

func scanChapterFavorite(row rowScanner) (ChapterFavorite, error) {
	var item ChapterFavorite
	var path, titles, locator string
	err := row.Scan(&item.ID, &item.BookID, &item.BookTitle, &item.FileVersion, &item.Available,
		&item.Source, &path, &titles, &locator, &item.Saved, &item.Note)
	if err == nil {
		item.Locator = json.RawMessage(locator)
		err = decodeChapterPath(&item, path, titles)
	}
	return item, err
}

func decodeChapterPath(item *ChapterFavorite, path, titles string) error {
	if err := json.Unmarshal([]byte(path), &item.Path); err != nil {
		return err
	}
	return json.Unmarshal([]byte(titles), &item.Titles)
}

// CurrentChapterFavorites 返回目录行需要的收藏状态，不传输长笔记或定位。
func (s *Store) CurrentChapterFavorites(ctx context.Context, bookID, version string) ([]ChapterFavoriteKey, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, source, node_path FROM reading_chapter_favorites
		WHERE book_id = ? AND file_version = ? AND saved = 1`, bookID, version)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]ChapterFavoriteKey, 0)
	for rows.Next() {
		var item ChapterFavoriteKey
		var path string
		if err := rows.Scan(&item.ID, &item.Source, &path); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(path), &item.Path); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Store) GetChapterFavorite(ctx context.Context, bookID string, id int64) (ChapterFavorite, error) {
	item, err := scanChapterFavorite(s.db.QueryRowContext(ctx, chapterProjection+` WHERE c.book_id = ? AND c.id = ?`, bookID, id))
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrBookNotFound
	}
	return item, err
}

func (s *Store) SetChapterFavorite(ctx context.Context, target ChapterFavorite, saved bool) (*ChapterFavorite, error) {
	path, _ := json.Marshal(target.Path)
	titles, _ := json.Marshal(target.Titles)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	current, err := readingFileVersion(ctx, tx, target.BookID)
	if err != nil {
		return nil, err
	}
	if current != target.FileVersion {
		return nil, ErrReadingFileVersion
	}
	if saved {
		_, err = tx.ExecContext(ctx, `
			INSERT INTO reading_chapter_favorites (book_id, file_version, source, node_path, titles, locator, saved)
			VALUES (?, ?, ?, ?, ?, ?, 1)
			ON CONFLICT(book_id,file_version,source,node_path) DO NOTHING`,
			target.BookID, current, target.Source, string(path), string(titles), string(target.Locator))
		if err != nil {
			return nil, err
		}
	}
	item, err := scanChapterFavorite(tx.QueryRowContext(ctx, chapterProjection+
		` WHERE c.book_id = ? AND c.file_version = ? AND c.source = ? AND c.node_path = ?`, target.BookID, current, target.Source, string(path)))
	if errors.Is(err, sql.ErrNoRows) && !saved {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	item.Saved = saved
	return writeChapterFavorite(ctx, tx, item)
}

func (s *Store) UpdateChapterFavorite(ctx context.Context, bookID string, id int64, saved *bool, note *string) (*ChapterFavorite, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	addsState := saved != nil && *saved || note != nil && *note != ""
	item, err := scanChapterFavorite(tx.QueryRowContext(ctx, chapterProjection+` WHERE c.book_id = ? AND c.id = ?`, bookID, id))
	if errors.Is(err, sql.ErrNoRows) {
		if !addsState {
			return nil, nil
		}
		return nil, ErrBookNotFound
	}
	if err != nil {
		return nil, err
	}
	if addsState && !item.Available {
		return nil, ErrReadingFileVersion
	}
	if saved != nil {
		item.Saved = *saved
	}
	if note != nil {
		item.Note = *note
	}
	return writeChapterFavorite(ctx, tx, item)
}

func writeChapterFavorite(ctx context.Context, tx *sql.Tx, item ChapterFavorite) (*ChapterFavorite, error) {
	remove := !item.Saved && item.Note == ""
	var err error
	if remove {
		_, err = tx.ExecContext(ctx, `DELETE FROM reading_chapter_favorites WHERE id = ?`, item.ID)
	} else {
		_, err = tx.ExecContext(ctx, `UPDATE reading_chapter_favorites SET saved = ?, note = ? WHERE id = ?`, item.Saved, item.Note, item.ID)
	}
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil || remove {
		return nil, err
	}
	return &item, nil
}

func (s *Store) ListReadingEntries(ctx context.Context, bookID string, all bool, before int64, beforeKind string, limit int) ([]ReadingEntry, error) {
	rows, err := s.db.QueryContext(ctx, `
		WITH entries AS (
			SELECT 'selection' AS kind, id, book_id, file_version, saved, note, section_titles AS titles,
				locator_payload AS locator, locator_type AS source, '' AS node_path, highlighted, quote, rects
			FROM reading_annotations
			WHERE (? = '' OR book_id = ?) AND (saved = 1 OR note <> '' OR (? = 1 AND highlighted = 1))
			UNION ALL
			SELECT 'chapter', id, book_id, file_version, saved, note, titles,
				locator, source, node_path, 0, '', '[]'
			FROM reading_chapter_favorites
			WHERE (? = '' OR book_id = ?) AND (saved = 1 OR note <> '')
		)
		SELECT e.kind, e.id, e.book_id, b.display_title, e.file_version, e.file_version = f.sha256,
			e.saved, e.note, e.titles, e.locator, e.source, e.node_path, e.highlighted, e.quote, e.rects
		FROM entries e JOIN books b ON b.id = e.book_id JOIN book_files f ON f.book_id = b.id
		WHERE (? = 0 OR e.id < ? OR (e.id = ? AND e.kind < ?))
		ORDER BY e.id DESC, e.kind DESC LIMIT ?`, bookID, bookID, all, bookID, bookID, before, before, before, beforeKind, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	entries := make([]ReadingEntry, 0)
	for rows.Next() {
		var entry ReadingEntry
		var item ReadingAnnotation
		var titles, path, locator, rects string
		err := rows.Scan(&entry.Kind, &item.ID, &item.BookID, &item.BookTitle, &item.FileVersion, &item.Available,
			&item.Saved, &item.Note, &titles, &locator, &item.LocatorType, &path, &item.Highlighted, &item.Quote, &rects)
		if err != nil {
			return nil, err
		}
		if entry.Kind == "chapter" {
			chapter := ChapterFavorite{ID: item.ID, BookID: item.BookID, BookTitle: item.BookTitle, FileVersion: item.FileVersion,
				Available: item.Available, Source: item.LocatorType, Locator: json.RawMessage(locator), Saved: item.Saved, Note: item.Note}
			if err := decodeChapterPath(&chapter, path, titles); err != nil {
				return nil, err
			}
			entry.Chapter = &chapter
		} else {
			item.LocatorPayload, item.Rects = json.RawMessage(locator), json.RawMessage(rects)
			if err := json.Unmarshal([]byte(titles), &item.SectionTitles); err != nil {
				return nil, err
			}
			entry.Selection = &item
		}
		entries = append(entries, entry)
	}
	return entries, rows.Err()
}

func (s *Store) ListReadingEntryBooks(ctx context.Context) ([]AnnotationBook, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT b.id, b.display_title FROM books b
		WHERE EXISTS (SELECT 1 FROM reading_annotations a WHERE a.book_id = b.id AND (a.saved = 1 OR a.note <> ''))
		   OR EXISTS (SELECT 1 FROM reading_chapter_favorites c WHERE c.book_id = b.id AND (c.saved = 1 OR c.note <> ''))
		ORDER BY b.display_title COLLATE NOCASE, b.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	books := make([]AnnotationBook, 0)
	for rows.Next() {
		var book AnnotationBook
		if err := rows.Scan(&book.ID, &book.Title); err != nil {
			return nil, err
		}
		books = append(books, book)
	}
	return books, rows.Err()
}
