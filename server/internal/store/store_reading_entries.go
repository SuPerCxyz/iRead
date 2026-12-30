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
	Sequence  int64              `json:"-"`
	CreatedAt *string            `json:"createdAt,omitempty"`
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

type ChapterState struct {
	ID    int64  `json:"id"`
	Saved bool   `json:"saved"`
	Note  string `json:"note"`
}

func (s *Store) CurrentChapterNotes(ctx context.Context, bookID, version string) ([]ChapterFavorite, error) {
	rows, err := s.db.QueryContext(ctx, chapterProjection+" WHERE c.book_id=? AND c.file_version=? ORDER BY c.id", bookID, version)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]ChapterFavorite, 0)
	for rows.Next() {
		item, err := scanChapterFavorite(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Store) SetChapterFavorite(ctx context.Context, target ChapterFavorite, saved bool) (*ChapterFavorite, error) {
	return s.ChangeChapter(ctx, target, nil, ChapterState{Saved: saved})
}

func (s *Store) ChangeChapter(ctx context.Context, target ChapterFavorite, expected *ChapterState, desired ChapterState) (*ChapterFavorite, error) {
	path, _ := json.Marshal(target.Path)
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
	item, err := scanChapterFavorite(tx.QueryRowContext(ctx, chapterProjection+
		` WHERE c.book_id=? AND c.file_version=? AND c.source=? AND c.node_path=?`, target.BookID, current, target.Source, string(path)))
	missing := errors.Is(err, sql.ErrNoRows)
	if err != nil && !missing {
		return nil, err
	}
	if expected != nil {
		if *expected != (ChapterState{ID: item.ID, Saved: item.Saved, Note: item.Note}) {
			return nil, ErrAnnotationConflict
		}
		item.Note = desired.Note
	}
	if missing {
		if !desired.Saved && item.Note == "" {
			return nil, nil
		}
		titles, _ := json.Marshal(target.Titles)
		result, err := tx.ExecContext(ctx, `INSERT INTO reading_chapter_favorites (book_id,file_version,source,node_path,titles,locator,saved,note) VALUES(?,?,?,?,?,?,?,?)`, target.BookID, current, target.Source, string(path), string(titles), string(target.Locator), desired.Saved, item.Note)
		if err != nil {
			return nil, err
		}
		id, err := result.LastInsertId()
		if err != nil {
			return nil, err
		}
		item, err = scanChapterFavorite(tx.QueryRowContext(ctx, chapterProjection+" WHERE c.id=?", id))
		if err != nil {
			return nil, err
		}
	}
	item.Saved = desired.Saved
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

type EntryFilter struct {
	BookID, Search, Tag, Color, Type string
	All                              bool
}
type EntryCounts struct {
	Total       int `json:"total"`
	Highlighted int `json:"highlighted"`
	Notes       int `json:"notes"`
	Saved       int `json:"saved"`
}

func (f EntryFilter) query(before int64) (string, []any) {
	q := `WITH entries AS (
			SELECT o.seq, o.created_at, 'selection' AS kind, a.id, book_id, file_version, saved, note, section_titles AS titles,
				locator_payload AS locator, locator_type AS source, '' AS node_path, highlighted, quote, rects, color
			FROM reading_annotations a JOIN reading_entry_order o ON o.annotation_id=a.id
			WHERE (? = '' OR book_id = ?) AND (saved = 1 OR note <> '' OR (? = 1 AND highlighted = 1))
			UNION ALL
			SELECT o.seq, o.created_at, 'chapter', c.id, book_id, file_version, saved, note, titles,
				locator, source, node_path, 0, '', '[]', ''
			FROM reading_chapter_favorites c JOIN reading_entry_order o ON o.chapter_id=c.id
			WHERE (? = '' OR book_id = ?) AND (saved = 1 OR note <> '')
		)
		SELECT e.* FROM entries e JOIN active_books b ON b.id = e.book_id
 WHERE (? = 0 OR e.seq < ?) AND (?='' OR EXISTS(SELECT 1 FROM book_tags t WHERE t.book_id=e.book_id AND t.tag=?))
          AND (? = '' OR instr(lower(e.quote),lower(?)) OR instr(lower(e.note),lower(?))
               OR EXISTS (SELECT 1 FROM json_each(e.titles) WHERE instr(lower(value),lower(?))))
		`
	args := []any{f.BookID, f.BookID, f.All, f.BookID, f.BookID, before, before, f.Tag, f.Tag, f.Search, f.Search, f.Search, f.Search}
	if f.Color != "" {
		q += " AND e.highlighted=1 AND e.color=?"
		args = append(args, f.Color)
	}
	switch f.Type {
	case "chapter":
		q += " AND e.kind='chapter'"
	case "highlight":
		q += " AND e.highlighted=1"
	case "note":
		q += " AND e.note<>''"
	case "saved":
		q += " AND e.saved=1"
	}
	return q, args
}

func (s *Store) CountReadingEntries(ctx context.Context, f EntryFilter) (EntryCounts, error) {
	var c EntryCounts
	q, args := f.query(0)
	err := s.db.QueryRowContext(ctx, `SELECT count(*),
        count(*) FILTER(WHERE highlighted=1),
        count(*) FILTER(WHERE note<>''),
        count(*) FILTER(WHERE saved=1)
        FROM (`+q+")", args...).Scan(&c.Total, &c.Highlighted, &c.Notes, &c.Saved)
	return c, err
}

func (s *Store) ListReadingEntries(ctx context.Context, f EntryFilter, before int64, limit int) ([]ReadingEntry, error) {
	q, args := f.query(before)
	rows, err := s.db.QueryContext(ctx, `SELECT e.seq, e.created_at, e.kind, e.id, e.book_id, b.display_title, e.file_version, e.file_version = f.sha256,
			e.saved, e.note, e.titles, e.locator, e.source, e.node_path, e.highlighted, e.quote, e.rects, e.color
 FROM (`+q+`) e JOIN books b ON b.id=e.book_id JOIN book_files f ON f.book_id=e.book_id
 ORDER BY e.seq DESC LIMIT ?`, append(args, limit)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	entries := make([]ReadingEntry, 0)
	for rows.Next() {
		var entry ReadingEntry
		var item ReadingAnnotation
		var titles, path, locator, rects string
		err := rows.Scan(&entry.Sequence, &entry.CreatedAt, &entry.Kind, &item.ID, &item.BookID, &item.BookTitle, &item.FileVersion, &item.Available,
			&item.Saved, &item.Note, &titles, &locator, &item.LocatorType, &path, &item.Highlighted, &item.Quote, &rects, &item.Color)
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

func (s *Store) ListReadingEntryBooks(ctx context.Context, all bool, tag string) ([]AnnotationBook, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT b.id, b.display_title FROM active_books b
		WHERE (?='' OR EXISTS(SELECT 1 FROM book_tags t WHERE t.book_id=b.id AND t.tag=?)) AND (EXISTS (SELECT 1 FROM reading_annotations a WHERE a.book_id = b.id AND (a.saved = 1 OR a.note <> '' OR (? = 1 AND a.highlighted = 1)))
		   OR EXISTS (SELECT 1 FROM reading_chapter_favorites c WHERE c.book_id = b.id AND (c.saved = 1 OR c.note <> '')))
		ORDER BY b.display_title COLLATE NOCASE, b.id`, tag, tag, all)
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

// LegacyReadingSequence resolves opaque cursors issued before migration 0016.
func (s *Store) LegacyReadingSequence(ctx context.Context, kind string, id int64) (int64, error) {
	query := "SELECT seq FROM reading_entry_order WHERE annotation_id = ?"
	if kind == "chapter" {
		query = "SELECT seq FROM reading_entry_order WHERE chapter_id = ?"
	}
	var seq int64
	err := s.db.QueryRowContext(ctx, query, id).Scan(&seq)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrReaderInvalidInput
	}
	return seq, err
}
