package store

import (
	"context"
	"strconv"
	"strings"
)

// 索引版本必须与当前原件一致。回顾排除当前章，并限制在实际覆盖过的章节内。
func (s *Store) Passages(ctx context.Context, book, mode, keyword string, number int) ([]SearchHit, error) {
	query := `SELECT b.id,b.display_title,b.format,b.index_version,f.sha256,p.kind,p.number,substr(p.content,1,2400)
 FROM search_passages p JOIN active_books b ON b.id=p.book_id
 JOIN search_books i ON i.book_id=b.id AND b.index_version=i.index_version
 JOIN book_files f ON f.book_id=b.id AND f.sha256=i.file_version
 WHERE (?1='' OR b.id=?1)`
	if mode != "speech" {
		query += " AND NOT EXISTS(SELECT 1 FROM private_books v WHERE v.book_id=b.id)"
	}
	args := []any{book}
	switch mode {
	case "speech":
		query = strings.Replace(query, "substr(p.content,1,2400)", "p.content", 1)
		query += " AND p.number>=?2 ORDER BY p.number LIMIT 1"
		args = append(args, number)
	case "notes":
		query = `SELECT b.id,b.display_title,b.format,b.index_version,f.sha256,'annotation',a.id,substr(a.quote||char(10)||a.note,1,2400)
 FROM reading_annotations a JOIN active_books b ON b.id=a.book_id JOIN book_files f ON f.book_id=b.id AND f.sha256=a.file_version
 WHERE b.id=?1 AND NOT EXISTS(SELECT 1 FROM private_books WHERE book_id=b.id) ORDER BY a.id DESC LIMIT 10`
	default:
		if number > 0 {
			query += " AND p.number=?2"
			args = append(args, number)
		}
		if keyword != "" {
			query = strings.Replace(query, "substr(p.content,1,2400)", "substr(p.content,max(1,instr(lower(p.content),lower(?"+strconv.Itoa(len(args)+1)+"))-800),2400)", 1)
			query += " AND instr(lower(p.content),lower(?" + strconv.Itoa(len(args)+1) + "))>0"
			args = append(args, keyword)
		}
		query += " ORDER BY p.number,b.id LIMIT 8"
	}
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	hits := []SearchHit{}
	for rows.Next() {
		var h SearchHit
		if err = rows.Scan(&h.BookID, &h.Title, &h.Format, &h.IndexVersion, &h.FileVersion, &h.Kind, &h.Number, &h.Excerpt); err != nil {
			return nil, err
		}
		hits = append(hits, h)
	}
	return hits, rows.Err()
}
