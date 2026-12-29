package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
)

var ErrReadingFileVersion = errors.New("原件版本已变化")

type ReadingAnnotation struct {
	Color          string          `json:"color"`
	ID             int64           `json:"id"`
	BookID         string          `json:"bookId"`
	BookTitle      string          `json:"bookTitle"`
	FileVersion    string          `json:"fileVersion"`
	Available      bool            `json:"available"`
	LocatorType    string          `json:"locatorType"`
	LocatorPayload json.RawMessage `json:"locatorPayload"`
	Rects          json.RawMessage `json:"rects"`
	Quote          string          `json:"quote"`
	Highlighted    bool            `json:"highlighted"`
	Saved          bool            `json:"saved"`
	Note           string          `json:"note,omitempty"`
	SectionTitles  []string        `json:"sectionTitles,omitempty"`
}

var ErrAnnotationConflict = errors.New("annotation conflict")

type AnnotationState struct {
	Color              string
	ID                 int64
	Highlighted, Saved bool
	Note               string
}

type ReadingAnnotationChange struct {
	Color             string
	Expected, Desired *AnnotationState
	Field             string
	Value             bool
	Note              string
}

func (c ReadingAnnotationChange) addsState() bool {
	if c.Desired != nil {
		return c.Desired.Highlighted || c.Desired.Saved || c.Desired.Note != ""
	}
	return c.Value || c.Note != ""
}

type AnnotationBook struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

const annotationProjection = `
	SELECT a.id, a.book_id, b.display_title, a.file_version, a.file_version = f.sha256,
		a.locator_type, a.locator_payload, a.rects, a.quote, a.highlighted, a.saved, a.note, a.section_titles, a.color
	FROM reading_annotations a JOIN books b ON b.id = a.book_id
	JOIN book_files f ON f.book_id = b.id`

func scanAnnotation(row rowScanner) (ReadingAnnotation, error) {
	var item ReadingAnnotation
	var locator, rects, titles string
	err := row.Scan(&item.ID, &item.BookID, &item.BookTitle, &item.FileVersion, &item.Available,
		&item.LocatorType, &locator, &rects, &item.Quote, &item.Highlighted, &item.Saved, &item.Note, &titles, &item.Color)
	if err == nil {
		item.LocatorPayload, item.Rects = json.RawMessage(locator), json.RawMessage(rects)
		err = json.Unmarshal([]byte(titles), &item.SectionTitles)
	}
	return item, err
}

type AnnotationFilter struct {
	Page, ID   int64
	SpineIndex *int64
}

func (s *Store) ListReadingAnnotations(ctx context.Context, bookID string, savedOnly bool, before int64, limit int, filter AnnotationFilter) ([]ReadingAnnotation, error) {
	query := annotationProjection + `
		WHERE NOT EXISTS(SELECT 1 FROM book_trash WHERE book_id=a.book_id) AND (? = '' OR a.book_id = ?) AND (? = 0 OR a.saved = 1) AND (? = 0 OR a.id < ?)
		`
	args := []any{bookID, bookID, savedOnly, before, before}
	switch {
	case filter.ID > 0:
		query += " AND a.id=?"
		args = append(args, filter.ID)
	case filter.SpineIndex != nil:
		query += " AND a.file_version=f.sha256 AND a.locator_type='epub-cfi' AND json_extract(a.locator_payload,'$.spineIndex')=?"
		args = append(args, *filter.SpineIndex)
	case filter.Page > 0:
		query += ` AND a.file_version=f.sha256 AND (
 (a.locator_type='comic-page' AND json_extract(a.locator_payload,'$.page')=?) OR
 (a.locator_type='pdf-page' AND EXISTS(SELECT 1 FROM json_each(a.rects) r WHERE json_extract(r.value,'$.page')=?)))`
		args = append(args, filter.Page, filter.Page)
	}
	rows, err := s.db.QueryContext(ctx, query+" ORDER BY a.id DESC LIMIT ?", append(args, limit)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]ReadingAnnotation, 0)
	for rows.Next() {
		item, err := scanAnnotation(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Store) ListExcerptBooks(ctx context.Context) ([]AnnotationBook, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT b.id, b.display_title FROM active_books b
		WHERE EXISTS (SELECT 1 FROM reading_annotations a WHERE a.book_id = b.id AND a.saved = 1)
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

func readingFileVersion(ctx context.Context, q readerQueryRower, bookID string) (string, error) {
	var version string
	err := q.QueryRowContext(ctx, `SELECT sha256 FROM book_files WHERE book_id = ?`, bookID).Scan(&version)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrBookNotFound
	}
	return version, err
}

func (s *Store) SetReadingAnnotation(ctx context.Context, bookID, version, key string, input ReadingAnnotation, change ReadingAnnotationChange) (*ReadingAnnotation, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	current, err := readingFileVersion(ctx, tx, bookID)
	if err != nil {
		return nil, err
	}
	if current != version {
		return nil, ErrReadingFileVersion
	}
	if change.Expected != nil {
		state := AnnotationState{Color: "yellow"}
		err := tx.QueryRowContext(ctx, "SELECT id,highlighted,saved,note,color FROM reading_annotations WHERE book_id=? AND file_version=? AND anchor_key=?", bookID, version, key).Scan(&state.ID, &state.Highlighted, &state.Saved, &state.Note, &state.Color)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		if change.Expected.Color == "" {
			state.Color = ""
		}
		if state != *change.Expected {
			return nil, ErrAnnotationConflict
		}
	}
	if change.addsState() {
		titles, err := json.Marshal(input.SectionTitles)
		if err != nil {
			return nil, err
		}
		_, err = tx.ExecContext(ctx, `
			INSERT INTO reading_annotations (
				book_id, file_version, anchor_key, locator_type, locator_payload, rects, quote, highlighted, saved, section_titles
			) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
			ON CONFLICT(book_id, file_version, anchor_key) DO UPDATE SET
				section_titles = CASE WHEN section_titles IN ('[]', 'null') THEN excluded.section_titles ELSE section_titles END`,
			bookID, version, key, input.LocatorType, string(input.LocatorPayload), string(input.Rects), input.Quote, string(titles))
		if err != nil {
			return nil, err
		}
	}
	item, err := scanAnnotation(tx.QueryRowContext(ctx, annotationProjection+
		` WHERE a.book_id = ? AND a.file_version = ? AND a.anchor_key = ?`, bookID, version, key))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return writeAnnotationState(ctx, tx, item, change)
}

func (s *Store) SetReadingAnnotationByID(ctx context.Context, bookID string, id int64, change ReadingAnnotationChange) (*ReadingAnnotation, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	item, err := scanAnnotation(tx.QueryRowContext(ctx, annotationProjection+
		` WHERE a.book_id = ? AND a.id = ?`, bookID, id))
	if errors.Is(err, sql.ErrNoRows) {
		if !change.addsState() {
			return nil, nil
		}
		return nil, ErrBookNotFound
	}
	if err != nil {
		return nil, err
	}
	if (change.addsState() || change.Color != "") && !item.Available {
		return nil, ErrReadingFileVersion
	}
	return writeAnnotationState(ctx, tx, item, change)
}

func writeAnnotationState(ctx context.Context, tx *sql.Tx, item ReadingAnnotation, change ReadingAnnotationChange) (*ReadingAnnotation, error) {
	if d := change.Desired; d != nil {
		item.Highlighted, item.Saved = d.Highlighted, d.Saved
		change.Color = d.Color
		// 使用显式笔记写入路径，以便在三个字段同时清空时正确删除。
		change.Field, change.Note = "note", d.Note
	}
	if item.LocatorType == "comic-page" && (change.Field == "highlighted" || item.Highlighted || change.Field == "color") {
		return nil, ErrReaderInvalidInput
	}
	if change.Color != "" {
		item.Color = change.Color
	}
	switch change.Field {
	case "color":
		if !item.Highlighted {
			return nil, ErrReaderInvalidInput
		}
	case "highlighted":
		item.Highlighted = change.Value
	case "saved":
		item.Saved = change.Value
	case "note":
		item.Note = change.Note
	default:
		return nil, ErrReaderInvalidInput
	}
	var err error
	remove := !item.Highlighted && !item.Saved && item.Note == ""
	if remove {
		if change.Field == "note" {
			// 只有明确清空笔记的写入才能解除数据库的旧服务删除保护。
			if _, err := tx.ExecContext(ctx, `UPDATE reading_annotations SET note = '' WHERE id = ?`, item.ID); err != nil {
				return nil, err
			}
		}
		_, err = tx.ExecContext(ctx, `DELETE FROM reading_annotations WHERE id = ?`, item.ID)
	} else {
		_, err = tx.ExecContext(ctx, `UPDATE reading_annotations SET highlighted = ?, saved = ?, note = ?, color=? WHERE id = ?`,
			item.Highlighted, item.Saved, item.Note, item.Color, item.ID)
	}
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	if remove || change.Field != "note" && !item.Highlighted && !item.Saved {
		return nil, nil
	}
	return &item, nil
}

type ReadingRange [2]int

type ReadingSection struct {
	Page   int      `json:"page"`
	Titles []string `json:"titles"`
}

type ReadingCoverage struct {
	FileVersion string           `json:"fileVersion"`
	Total       int              `json:"total"`
	Ranges      []ReadingRange   `json:"ranges"`
	Sections    []ReadingSection `json:"sections"`
}

func readCoverage(ctx context.Context, q readerQueryRower, bookID, version string) (ReadingCoverage, error) {
	result := ReadingCoverage{FileVersion: version, Ranges: []ReadingRange{}, Sections: []ReadingSection{}}
	var ranges, sections string
	err := q.QueryRowContext(ctx, `SELECT total, ranges_json, sections_json FROM reading_coverage
		WHERE book_id = ? AND file_version = ?`, bookID, version).Scan(&result.Total, &ranges, &sections)
	if errors.Is(err, sql.ErrNoRows) {
		return result, nil
	}
	if err != nil {
		return ReadingCoverage{}, err
	}
	if err := json.Unmarshal([]byte(ranges), &result.Ranges); err != nil {
		return ReadingCoverage{}, err
	}
	if err := json.Unmarshal([]byte(sections), &result.Sections); err != nil {
		return ReadingCoverage{}, err
	}
	return result, nil
}

func (s *Store) GetReadingCoverage(ctx context.Context, bookID string) (ReadingCoverage, error) {
	version, err := readingFileVersion(ctx, s.db, bookID)
	if err != nil {
		return ReadingCoverage{}, err
	}
	return readCoverage(ctx, s.db, bookID, version)
}

func (s *Store) MergeReadingCoverage(ctx context.Context, bookID string, input ReadingCoverage) (ReadingCoverage, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ReadingCoverage{}, err
	}
	defer tx.Rollback()
	version, err := readingFileVersion(ctx, tx, bookID)
	if err != nil {
		return ReadingCoverage{}, err
	}
	if input.FileVersion != version {
		return ReadingCoverage{}, ErrReadingFileVersion
	}
	result, err := readCoverage(ctx, tx, bookID, version)
	if err != nil {
		return ReadingCoverage{}, err
	}
	if result.Total != 0 && input.Total != result.Total {
		return ReadingCoverage{}, ErrReaderInvalidInput
	}
	result.Total = input.Total
	result.Ranges = mergeReadingRanges(append(result.Ranges, input.Ranges...))
	if len(result.Ranges) > 100_000 {
		return ReadingCoverage{}, ErrReaderInvalidInput
	}
	if len(input.Sections) > 0 {
		// 多个客户端可能只看到了部分章节。按页合并以保留已取得标题。
		byPage := make(map[int][]string, len(result.Sections)+len(input.Sections))
		for _, section := range append(result.Sections, input.Sections...) {
			byPage[section.Page] = section.Titles
		}
		if len(byPage) > 10_000 {
			return ReadingCoverage{}, ErrReaderInvalidInput
		}
		result.Sections = make([]ReadingSection, 0, len(byPage))
		for page, titles := range byPage {
			result.Sections = append(result.Sections, ReadingSection{Page: page, Titles: titles})
		}
		slices.SortFunc(result.Sections, func(a, b ReadingSection) int { return a.Page - b.Page })
	}
	ranges, err := json.Marshal(result.Ranges)
	if err != nil {
		return ReadingCoverage{}, err
	}
	sections, err := json.Marshal(result.Sections)
	if err != nil {
		return ReadingCoverage{}, err
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO reading_coverage (book_id, file_version, total, ranges_json, sections_json)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(book_id, file_version) DO UPDATE SET
			ranges_json = excluded.ranges_json, sections_json = excluded.sections_json`,
		bookID, version, result.Total, string(ranges), string(sections)); err != nil {
		return ReadingCoverage{}, fmt.Errorf("store: 保存阅读分布: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return ReadingCoverage{}, err
	}
	return result, nil
}

func mergeReadingRanges(ranges []ReadingRange) []ReadingRange {
	slices.SortFunc(ranges, func(a, b ReadingRange) int { return a[0] - b[0] })
	merged := make([]ReadingRange, 0, len(ranges))
	for _, interval := range ranges {
		last := len(merged) - 1
		if last < 0 || interval[0] > merged[last][1]+1 {
			merged = append(merged, interval)
		} else {
			merged[last][1] = max(merged[last][1], interval[1])
		}
	}
	return merged
}
