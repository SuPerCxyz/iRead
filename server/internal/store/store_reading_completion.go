package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	readerprogress "iread/server/internal/reader/progress"
)

type BookCompletion struct {
	Finished       bool `json:"finished"`
	ManualFinished bool `json:"manualFinished"`
}

const manuallyFinishedExpr = `EXISTS (SELECT 1 FROM reading_completions rc WHERE rc.book_id = b.id AND rc.manual_active = 1)`

const restartedExpr = `EXISTS (SELECT 1 FROM reading_restarts rr WHERE rr.book_id = b.id AND rr.file_version = rp.file_version AND rr.file_version = f.sha256)`

// 重读起点有独立身份；单页书保持在读，原地保存增加 revision 也不会判读完。
const naturalFinishedExpr = `COALESCE(rp.file_version = f.sha256 AND (
	rp.progress_percent >= 99.5 OR (
		m.page_count > 0 AND rp.locator_type IN ('pdf-page', 'comic-page')
		AND typeof(json_extract(rp.locator_payload, '$.page')) = 'integer'
		AND json_extract(rp.locator_payload, '$.page') >= m.page_count
	)
) AND NOT EXISTS (
	SELECT 1 FROM reading_restarts rr WHERE rr.book_id = b.id AND rr.file_version = rp.file_version
	AND (rr.start_revision = rp.revision OR (m.page_count = 1 AND rp.locator_type IN ('pdf-page', 'comic-page'))
		OR (rp.locator_type = 'epub-cfi' AND rr.start_locator_type = 'epub-cfi'
			AND json_extract(rp.locator_payload, '$.cfi') = json_extract(rr.start_locator, '$.cfi')))
), 0)`

const finishedExpr = `(` + manuallyFinishedExpr + ` OR ` + naturalFinishedExpr + `)`

func (s *Store) SetManualBookCompletion(ctx context.Context, bookID string, finished bool) (BookCompletion, error) {
	var state BookCompletion
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return state, err
	}
	defer tx.Rollback()
	exists, err := readerBookExists(ctx, tx, bookID)
	if err != nil {
		return state, err
	}
	if !exists {
		return state, ErrBookNotFound
	}
	err = setManualState(ctx, tx, bookID, finished, formatStoreTime(s.nowUTC()))
	if err != nil {
		return state, err
	}
	err = tx.QueryRowContext(ctx, `SELECT `+finishedExpr+`, `+manuallyFinishedExpr+bookSummaryFrom+` WHERE b.id = ?`, bookID).
		Scan(&state.Finished, &state.ManualFinished)
	if errors.Is(err, sql.ErrNoRows) {
		return state, ErrBookNotFound
	}
	if err != nil {
		return state, err
	}
	return state, tx.Commit()
}

func currentNaturalCompletion(ctx context.Context, tx *sql.Tx, bookID string) (bool, error) {
	var finished bool
	err := tx.QueryRowContext(ctx, `SELECT `+naturalFinishedExpr+bookSummaryFrom+` WHERE b.id = ?`, bookID).Scan(&finished)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return finished, err
}

func sameCompletionPlace(a, b ReadingProgress) bool {
	if a.FileVersion != b.FileVersion || a.LocatorType != b.LocatorType {
		return false
	}
	left, leftErr := readerprogress.BuildBookmarkLocatorKey(a.LocatorType, a.LocatorPayload)
	right, rightErr := readerprogress.BuildBookmarkLocatorKey(b.LocatorType, b.LocatorPayload)
	return leftErr == nil && rightErr == nil && left == right
}

func sameRestartPlace(ctx context.Context, tx *sql.Tx, version, bookID, locatorType string, locator json.RawMessage) (bool, error) {
	start := ReadingProgress{FileVersion: version}
	var raw string
	err := tx.QueryRowContext(ctx, `SELECT start_locator_type, start_locator FROM reading_restarts WHERE book_id = ? AND file_version = ?`, bookID, version).
		Scan(&start.LocatorType, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	start.LocatorPayload = json.RawMessage(raw)
	return sameCompletionPlace(start, ReadingProgress{FileVersion: version, LocatorType: locatorType, LocatorPayload: locator}), nil
}

func updateProgressCompletion(ctx context.Context, tx *sql.Tx, original *ReadingProgress, written ReadingProgress, restart, previouslyFinished bool, now string) error {
	if restart {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO reading_restarts (book_id, file_version, start_revision, start_locator_type, start_locator) VALUES (?, ?, ?, ?, ?)
			ON CONFLICT(book_id) DO UPDATE SET file_version = excluded.file_version, start_revision = excluded.start_revision,
				start_locator_type = excluded.start_locator_type, start_locator = excluded.start_locator`,
			written.BookID, written.FileVersion, written.Revision, written.LocatorType, string(written.LocatorPayload)); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `UPDATE reading_completions SET manual_active = 0 WHERE book_id = ? AND manual_active = 1`, written.BookID)
		return err
	}
	if previouslyFinished || (original != nil && sameCompletionPlace(*original, written)) {
		return nil
	}
	finished, err := currentNaturalCompletion(ctx, tx, written.BookID)
	if err != nil || !finished {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO reading_completions (book_id, completed_at, source) VALUES (?, ?, 'progress')`, written.BookID, now); err != nil {
		return fmt.Errorf("store: 保存自然完成时间失败: %w", err)
	}
	return nil
}

func setManualState(ctx context.Context, tx *sql.Tx, bookID string, finished bool, now string) error {
	var err error
	if finished {
		_, err = tx.ExecContext(ctx, `
			INSERT INTO reading_completions (book_id, completed_at, source, manual_active)
			VALUES (?, ?, 'manual', 1) ON CONFLICT(book_id) WHERE manual_active = 1 DO NOTHING`, bookID, now)
	} else {
		_, err = tx.ExecContext(ctx, `DELETE FROM reading_completions WHERE book_id = ? AND manual_active = 1`, bookID)
	}
	return err
}
