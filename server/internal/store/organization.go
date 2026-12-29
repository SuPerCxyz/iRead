package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

type Edition struct {
	BookID string `json:"bookId"`
	Title  string `json:"title"`
	Format string `json:"format"`
	Reason string `json:"reason"`
}

// 只给出可能相关的原件，永不合并不同版本的进度、笔记或隐私状态。
func (s *Store) Editions(ctx context.Context, id string) ([]Edition, error) {
	rows, err := s.db.QueryContext(ctx, `WITH source AS (
 SELECT b.display_title,m.identifier,m.authors_json FROM active_books b JOIN book_metadata m ON m.book_id=b.id WHERE b.id=?
 ), candidates AS (
 SELECT b.id,b.display_title,b.format,CASE
 WHEN trim(coalesce(s.identifier,''))<>'' AND trim(s.identifier)=trim(m.identifier) COLLATE NOCASE THEN 'identifier'
 WHEN s.display_title=b.display_title COLLATE NOCASE AND s.authors_json=m.authors_json
 AND s.authors_json NOT IN ('','[]','null') THEN 'title-author' END AS reason
 FROM source s JOIN active_books b ON b.id<>? JOIN book_metadata m ON m.book_id=b.id
 ) SELECT id,display_title,format,reason FROM candidates WHERE reason IS NOT NULL ORDER BY reason,display_title,id LIMIT 20`, id, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []Edition{}
	for rows.Next() {
		var item Edition
		if err := rows.Scan(&item.BookID, &item.Title, &item.Format, &item.Reason); err != nil {
			return nil, err
		}
		list = append(list, item)
	}
	return list, rows.Err()
}

type OrganizationItem struct {
	SHA256   string   `json:"sha256"`
	Title    string   `json:"title"`
	Favorite bool     `json:"favorite"`
	Tags     []string `json:"tags"`
}
type OrganizationSummary struct {
	Matched        int   `json:"matched"`
	Unmatched      int   `json:"unmatched"`
	AddedTags      int64 `json:"addedTags"`
	AddedFavorites int64 `json:"addedFavorites"`
}

func (s *Store) Organization(ctx context.Context) ([]OrganizationItem, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT f.sha256,b.display_title,`+bookFavoriteExpr+`,
 (SELECT json_group_array(tag ORDER BY tag) FROM book_tags t WHERE t.book_id=b.id)
 FROM active_books b JOIN book_files f ON f.book_id=b.id
 WHERE EXISTS(SELECT 1 FROM book_tags t WHERE t.book_id=b.id) OR `+bookFavoriteExpr+` ORDER BY f.sha256`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []OrganizationItem{}
	for rows.Next() {
		var item OrganizationItem
		var tags string
		if err := rows.Scan(&item.SHA256, &item.Title, &item.Favorite, &tags); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(tags), &item.Tags); err != nil {
			return nil, err
		}
		list = append(list, item)
	}
	return list, rows.Err()
}

// 预览与落地使用相同事务路径。无副作用的预览在返回前回滚。
func (s *Store) MergeOrganization(ctx context.Context, items []OrganizationItem, apply bool) (OrganizationSummary, error) {
	var result OrganizationSummary
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return result, err
	}
	defer tx.Rollback()
	for _, item := range items {
		var id string
		err := tx.QueryRowContext(ctx, "SELECT f.book_id FROM book_files f JOIN active_books b ON f.book_id=b.id WHERE f.sha256=?", item.SHA256).Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			result.Unmatched++
			continue
		}
		if err != nil {
			return result, err
		}
		result.Matched++
		if item.Favorite {
			res, err := tx.ExecContext(ctx, "INSERT INTO book_favorites(book_id) VALUES(?) ON CONFLICT DO NOTHING", id)
			if err != nil {
				return result, err
			}
			n, err := res.RowsAffected()
			if err != nil {
				return result, err
			}
			result.AddedFavorites += n
		}
		for _, tag := range item.Tags {
			res, err := tx.ExecContext(ctx, "INSERT INTO book_tags(book_id,tag) VALUES(?,?) ON CONFLICT DO NOTHING", id, tag)
			if err != nil {
				return result, err
			}
			n, err := res.RowsAffected()
			if err != nil {
				return result, err
			}
			result.AddedTags += n
		}
	}
	if apply {
		return result, tx.Commit()
	}
	return result, nil
}
