package store

import (
	"context"
	"database/sql"
)

type NovelMark struct {
	ID        string  `json:"id"`
	ChapterID string  `json:"chapterId"`
	SourceID  string  `json:"sourceId"`
	Kind      string  `json:"kind"`
	Offset    float64 `json:"offset"`
	Quote     string  `json:"quote"`
	Note      string  `json:"note"`
	Color     string  `json:"color"`
	Revision  int64   `json:"revision"`
	UpdatedAt string  `json:"updatedAt"`
}

func (s *Store) NovelMarks(ctx context.Context, id string) ([]NovelMark, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT m.id,m.chapter_id,c.source_id,m.kind,m.position,m.quote,m.note,m.color,m.revision,m.updated_at
 FROM novel_marks m JOIN novel_chapters c ON m.chapter_id=c.id JOIN novel_sources s ON c.source_id=s.id WHERE s.novel_id=? ORDER BY m.updated_at DESC`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	marks := []NovelMark{}
	for rows.Next() {
		var m NovelMark
		if err := rows.Scan(&m.ID, &m.ChapterID, &m.SourceID, &m.Kind, &m.Offset, &m.Quote, &m.Note, &m.Color, &m.Revision, &m.UpdatedAt); err != nil {
			return nil, err
		}
		marks = append(marks, m)
	}
	return marks, rows.Err()
}

func (s *Store) ChangeNovelMark(ctx context.Context, id string, m NovelMark, remove bool) (NovelMark, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return m, err
	}
	defer tx.Rollback()
	if m.ID != "" {
		var cur NovelMark
		err = tx.QueryRowContext(ctx, `SELECT m.id,m.chapter_id,c.source_id,m.kind,m.position,m.quote,m.note,m.color,m.revision,m.updated_at
 FROM novel_marks m JOIN novel_chapters c ON m.chapter_id=c.id JOIN novel_sources s ON c.source_id=s.id WHERE s.novel_id=? AND m.id=?`, id, m.ID).
			Scan(&cur.ID, &cur.ChapterID, &cur.SourceID, &cur.Kind, &cur.Offset, &cur.Quote, &cur.Note, &cur.Color, &cur.Revision, &cur.UpdatedAt)
		if err != nil {
			return m, err
		}
		if cur.Revision != m.Revision {
			return cur, ErrNovelConflict
		}
		m.SourceID = cur.SourceID
		if !remove && cur.ChapterID != m.ChapterID {
			return cur, sql.ErrNoRows
		}
	} else {
		if remove || m.Revision != 0 {
			return m, sql.ErrNoRows
		}
		if err = tx.QueryRowContext(ctx, `SELECT c.source_id FROM novel_chapters c JOIN novel_sources s ON s.id=c.source_id WHERE c.id=? AND s.novel_id=?`, m.ChapterID, id).Scan(&m.SourceID); err != nil {
			return m, err
		}
		m.ID, err = newStoreID()
		if err != nil {
			return m, err
		}
	}
	if remove {
		_, err = tx.ExecContext(ctx, "DELETE FROM novel_marks WHERE id=?", m.ID)
	} else {
		m.UpdatedAt = novelNow()
		m.Revision++
		_, err = tx.ExecContext(ctx, `INSERT INTO novel_marks VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,position=excluded.position,
 quote=excluded.quote,note=excluded.note,color=excluded.color,revision=excluded.revision,updated_at=excluded.updated_at`,
			m.ID, m.ChapterID, m.Kind, m.Offset, m.Quote, m.Note, m.Color, m.Revision, m.UpdatedAt)
	}
	if err != nil {
		return m, err
	}
	return m, tx.Commit()
}
