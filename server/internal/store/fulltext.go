package store

import (
	"context"
	"strings"
	"unicode/utf8"
)

type SearchPassage struct {
	Kind    string
	Number  int
	Content string
}
type SearchHit struct {
	IndexVersion int64  `json:"indexVersion"`
	ID           int64  `json:"-"`
	BookID       string `json:"bookId"`
	Title        string `json:"title"`
	Format       string `json:"format"`
	FileVersion  string `json:"fileVersion"`
	Kind         string `json:"kind"`
	Number       int    `json:"number"`
	Excerpt      string `json:"excerpt"`
}

const indexedBooks = ` FROM active_books b JOIN book_files f ON b.id=f.book_id
 LEFT JOIN search_books s ON s.book_id=b.id AND s.file_version=f.sha256 AND s.index_version=b.index_version
 WHERE b.status='ready' AND b.format NOT IN ('cbz','cbr')`

func (s *Store) SearchCounts(ctx context.Context) (indexed, pending int, err error) {
	err = s.db.QueryRowContext(ctx, "SELECT count(s.book_id),count(*)-count(s.book_id)"+indexedBooks).Scan(&indexed, &pending)
	return
}

func (s *Store) PendingSearchBooks(ctx context.Context) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT b.id"+indexedBooks+" AND s.book_id IS NULL ORDER BY b.created_at DESC,b.id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		result = append(result, id)
	}
	return result, rows.Err()
}

func (s *Store) ReplaceSearchIndex(ctx context.Context, source BookSource, passages []SearchPassage) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, "DELETE FROM search_books WHERE book_id=?", source.BookID); err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, `INSERT INTO search_books(book_id,file_version,index_version)
 SELECT b.id,f.sha256,b.index_version FROM active_books b JOIN book_files f ON b.id=f.book_id
 WHERE b.id=? AND f.sha256=? AND b.index_version=? AND b.status='ready'`, source.BookID, source.SHA256, source.IndexVersion)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrReadingFileVersion
	}
	stmt, err := tx.PrepareContext(ctx, "INSERT INTO search_passages(book_id,kind,number,content) VALUES(?,?,?,?)")
	if err != nil {
		return err
	}
	defer stmt.Close()
	for _, p := range passages {
		if _, err = stmt.ExecContext(ctx, source.BookID, p.Kind, p.Number, p.Content); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) SearchText(ctx context.Context, query string, before int64, limit int) ([]SearchHit, error) {
	sqlText := `SELECT p.id,p.book_id,b.display_title,b.format,s.file_version,s.index_version,p.kind,p.number,substr(p.content,max(1,instr(lower(p.content),lower(?))-60),220)
 FROM search_passages p JOIN search_books s ON s.book_id=p.book_id
 JOIN active_books b ON b.id=s.book_id AND b.index_version=s.index_version
 JOIN book_files f ON f.book_id=b.id AND s.file_version=f.sha256
 WHERE b.status='ready' AND p.id<?`
	args := []any{query, before}
	if utf8.RuneCountInString(query) >= 3 {
		sqlText += " AND p.id IN (SELECT rowid FROM search_text WHERE search_text MATCH ?)"
		args = append(args, `"`+strings.ReplaceAll(query, `"`, `""`)+`"`)
	} else {
		sqlText += " AND instr(lower(p.content),lower(?))>0"
		args = append(args, query)
	}
	sqlText += " ORDER BY p.id DESC LIMIT ?"
	rows, err := s.db.QueryContext(ctx, sqlText, append(args, limit)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	hits := make([]SearchHit, 0, limit)
	for rows.Next() {
		var hit SearchHit
		if err := rows.Scan(&hit.ID, &hit.BookID, &hit.Title, &hit.Format, &hit.FileVersion, &hit.IndexVersion, &hit.Kind, &hit.Number, &hit.Excerpt); err != nil {
			return nil, err
		}
		hits = append(hits, hit)
	}
	return hits, rows.Err()
}
