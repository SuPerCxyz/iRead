package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

type DocumentPosition struct {
	Kind   string   `json:"kind"`
	Line   *int     `json:"line,omitempty"`
	Page   *int     `json:"page,omitempty"`
	Chunk  *int     `json:"chunk,omitempty"`
	Offset *float64 `json:"offset"`
}

type DocumentProgress struct {
	Position *DocumentPosition `json:"position"`
	Revision int64             `json:"revision"`
}

type DocumentIdentity struct {
	BookID         string
	FileVersion    string
	PreviewVersion string
	IndexVersion   int64
}

func (s *Store) GetDocumentProgress(ctx context.Context, key DocumentIdentity) (DocumentProgress, error) {
	var result DocumentProgress
	var raw string
	err := s.db.QueryRowContext(ctx, `SELECT position, revision FROM document_positions WHERE book_id=? AND file_version=? AND preview_version=?`, key.BookID, key.FileVersion, key.PreviewVersion).Scan(&raw, &result.Revision)
	if errors.Is(err, sql.ErrNoRows) {
		err = s.db.QueryRowContext(ctx, "SELECT coalesce((SELECT high_revision FROM reading_resets WHERE book_id=? AND file_version=?),0)", key.BookID, key.FileVersion).Scan(&result.Revision)
		return result, err
	}
	if err != nil {
		return result, err
	}
	err = json.Unmarshal([]byte(raw), &result.Position)
	return result, err
}

var ErrDocumentConflict = errors.New("document progress changed")

// 以同一 SQL 写入验证原件、索引及修订。丢失响应后重发同一位置保持幂等。
func (s *Store) PutDocumentProgress(ctx context.Context, key DocumentIdentity, base int64, position DocumentPosition) (DocumentProgress, error) {
	bytes, err := json.Marshal(position)
	if err != nil {
		return DocumentProgress{}, err
	}
	raw := string(bytes)
	var revision int64
	err = s.db.QueryRowContext(ctx, `
  INSERT INTO document_positions(book_id,file_version,preview_version,position,revision,updated_at)
  SELECT b.id, f.sha256, ?, ?, 1+coalesce((SELECT high_revision FROM reading_resets WHERE book_id=b.id),0), ? FROM books b JOIN book_files f ON f.book_id=b.id
  WHERE b.id=? AND b.status='ready' AND f.sha256=? AND b.index_version=?
    AND (?=coalesce((SELECT high_revision FROM reading_resets WHERE book_id=b.id AND file_version=f.sha256),0) OR EXISTS (SELECT 1 FROM document_positions d WHERE d.book_id=b.id AND d.file_version=f.sha256 AND d.preview_version=?))
  ON CONFLICT(book_id,file_version,preview_version) DO UPDATE SET
    position=excluded.position,
    revision=revision+(position<>excluded.position),
    updated_at=CASE WHEN position=excluded.position THEN updated_at ELSE excluded.updated_at END
  WHERE revision=? OR position=excluded.position
  RETURNING revision`, key.PreviewVersion, raw, formatStoreTime(s.nowUTC()), key.BookID, key.FileVersion, key.IndexVersion, base, key.PreviewVersion, base).Scan(&revision)
	if errors.Is(err, sql.ErrNoRows) {
		return DocumentProgress{}, ErrDocumentConflict
	}
	if err != nil {
		return DocumentProgress{}, err
	}
	return DocumentProgress{Position: &position, Revision: revision}, nil
}
