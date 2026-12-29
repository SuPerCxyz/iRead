package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

type ReadingReset struct {
	Cleared      bool   `json:"cleared"`
	FileVersion  string `json:"fileVersion"`
	BaseRevision string `json:"baseRevision"`
	CanUndo      bool   `json:"canUndo"`
	CanReset     bool   `json:"canReset"`
	CanUnread    bool   `json:"canUnread"`
}

var ErrResetConflict = errors.New("reset state changed")

func readReset(ctx context.Context, tx *sql.Tx, id string) (ReadingReset, error) {
	var state ReadingReset
	var revision, manual, high, count int64
	err := tx.QueryRowContext(ctx, `SELECT f.sha256,
 coalesce((SELECT id FROM reading_completions WHERE book_id=f.book_id AND manual_active=1),0),
 coalesce((SELECT revision FROM reading_progress WHERE book_id=f.book_id),
 (SELECT sum(revision) FROM document_positions WHERE book_id=f.book_id),0),
 (SELECT count(*) FROM document_positions WHERE book_id=f.book_id),
 coalesce(r.high_revision,0), coalesce(r.can_undo=1 AND r.file_version=f.sha256,0)
 FROM book_files f LEFT JOIN reading_resets r ON r.book_id=f.book_id WHERE f.book_id=?`, id).Scan(&state.FileVersion, &manual, &revision, &count, &high, &state.CanUndo)
	if errors.Is(err, sql.ErrNoRows) {
		return state, ErrBookNotFound
	}
	state.Cleared = revision == 0 && high > 0
	state.BaseRevision = fmt.Sprintf("%d-%d-%d-%d-%t", manual, revision, count, high, state.CanUndo)
	state.CanReset = !state.CanUndo && revision > 0
	state.CanUnread = !state.CanUndo && (revision > 0 || manual > 0)
	return state, err
}

// 操作仅影响当前进度。历史阅读会话、完成记录、分布、书签和标注保持不动。
func (s *Store) ReadingReset(ctx context.Context, id, action, version, base string) (ReadingReset, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ReadingReset{}, err
	}
	defer tx.Rollback()
	state, err := readReset(ctx, tx, id)
	if err != nil || action == "" {
		return state, err
	}
	if version != state.FileVersion || base != state.BaseRevision {
		return state, ErrResetConflict
	}
	switch {
	case action == "undo" && state.CanUndo:
		err = undoReset(ctx, tx, id)
	case action == "reset" && state.CanReset, action == "unread" && state.CanUnread:
		err = takeReset(ctx, tx, id, action == "unread")
	default:
		return state, ErrResetConflict
	}
	if err != nil {
		return state, err
	}
	state, err = readReset(ctx, tx, id)
	if err != nil {
		return state, err
	}
	return state, tx.Commit()
}

func takeReset(ctx context.Context, tx *sql.Tx, id string, unread bool) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO reading_resets(book_id,file_version,manual_id,high_revision,can_undo,snapshot)
 SELECT f.book_id,f.sha256,
 coalesce((SELECT id FROM reading_completions WHERE book_id=f.book_id AND manual_active=1 AND ?),0),
 1+max(coalesce(old.high_revision,0),coalesce(p.revision,0),coalesce((SELECT max(revision) FROM document_positions WHERE book_id=f.book_id),0)),1,
 json_object('progress',CASE WHEN p.book_id IS NOT NULL THEN json_array(p.file_version,p.format,p.locator_type,p.locator_payload,p.progress_percent,p.client_mutation_id,p.updated_at) END,
 'restart',CASE WHEN rr.book_id IS NOT NULL THEN json_array(rr.file_version,rr.start_revision,rr.start_locator_type,rr.start_locator,rr.start_revision=p.revision) END,
 'documents',json((SELECT json_group_array(json_array(file_version,preview_version,position,updated_at)) FROM document_positions WHERE book_id=f.book_id)))
 FROM book_files f LEFT JOIN reading_progress p ON p.book_id=f.book_id
 LEFT JOIN reading_restarts rr ON rr.book_id=f.book_id LEFT JOIN reading_resets old ON old.book_id=f.book_id WHERE f.book_id=?
 ON CONFLICT(book_id) DO UPDATE SET file_version=excluded.file_version,manual_id=excluded.manual_id,
 high_revision=excluded.high_revision,can_undo=1,snapshot=excluded.snapshot`, unread, id)
	if err != nil {
		return err
	}
	for _, query := range []string{
		"DELETE FROM reading_restarts WHERE book_id=?",
		"DELETE FROM reading_progress WHERE book_id=?",
		"DELETE FROM document_positions WHERE book_id=?",
	} {
		if _, err = tx.ExecContext(ctx, query, id); err != nil {
			return err
		}
	}
	if unread {
		_, err = tx.ExecContext(ctx, "UPDATE reading_completions SET manual_active=0 WHERE manual_active=1 AND book_id=?", id)
	}
	return err
}

func undoReset(ctx context.Context, tx *sql.Tx, id string) error {
	var raw string
	var high, manual int64
	if err := tx.QueryRowContext(ctx, "SELECT snapshot,high_revision,manual_id FROM reading_resets WHERE book_id=?", id).Scan(&raw, &high, &manual); err != nil {
		return err
	}
	if manual != 0 {
		if _, err := tx.ExecContext(ctx, "UPDATE reading_completions SET manual_active=1 WHERE id=? AND book_id=?", manual, id); err != nil {
			return err
		}
	}
	for _, query := range []string{
		`INSERT INTO reading_progress(book_id,file_version,format,locator_type,locator_payload,progress_percent,client_mutation_id,revision,updated_at)
 SELECT ?,value->>0,value->>1,value->>2,value->>3,value->>4,value->>5,?,value->>6 FROM json_each(?) WHERE key='progress' AND type='array'`,
		`INSERT INTO reading_restarts(book_id,file_version,start_revision,start_locator_type,start_locator)
 SELECT ?,value->>0,CASE WHEN value->>4 THEN ? ELSE value->>1 END,value->>2,value->>3 FROM json_each(?) WHERE key='restart' AND type='array'`,
		`INSERT INTO document_positions(book_id,revision,file_version,preview_version,position,updated_at)
 SELECT ?,?,value->>0,value->>1,value->>2,value->>3 FROM json_each(?,'$.documents')`,
	} {
		if _, err := tx.ExecContext(ctx, query, id, high+1, raw); err != nil {
			return err
		}
	}
	_, err := tx.ExecContext(ctx, "UPDATE reading_resets SET can_undo=0,snapshot='{}' WHERE book_id=?", id)
	return err
}
