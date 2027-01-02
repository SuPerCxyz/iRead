package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"
)

type Publication struct {
	ID           int64  `json:"id"`
	Kind         string `json:"kind"`
	Title        string `json:"title"`
	URL          string `json:"url"`
	Selector     string `json:"selector"`
	BodySelector string `json:"bodySelector"`
	Paused       bool   `json:"paused"`
	Checked      int64  `json:"checked"`
	Issue        string `json:"issue"`
	Revision     int64  `json:"revision"`
	Parts        []Part `json:"parts,omitempty"`
	FirstID      int64  `json:"firstId"`
	Total        int    `json:"total"`
	Unread       int    `json:"unread"`
}
type Part struct {
	History  []string `json:"history,omitempty"`
	ID       int64    `json:"id"`
	URL      string   `json:"url"`
	Title    string   `json:"title"`
	Body     string   `json:"body,omitempty"`
	Finished bool     `json:"finished"`
	Book     string   `json:"book"`
	Version  int64    `json:"version"`
}

func (s *Store) Publications(ctx context.Context, id int64) ([]Publication, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT p.id,p.kind,p.title,p.url,p.selector,p.body_selector,p.paused,p.checked,p.issue,p.revision,coalesce(min(c.id),0),count(c.id),coalesce(sum(c.finished=0),0) FROM publications p LEFT JOIN publication_parts c ON p.id=c.publication AND c.ordinal>=0 WHERE ?=0 OR p.id=? GROUP BY p.id ORDER BY p.id DESC`, id, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []Publication{}
	for rows.Next() {
		var p Publication
		if err = rows.Scan(&p.ID, &p.Kind, &p.Title, &p.URL, &p.Selector, &p.BodySelector, &p.Paused, &p.Checked, &p.Issue, &p.Revision, &p.FirstID, &p.Total, &p.Unread); err != nil {
			return nil, err
		}
		list = append(list, p)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if id == 0 {
		return list, nil
	}
	if len(list) == 0 {
		return nil, sql.ErrNoRows
	}
	rows, err = s.db.QueryContext(ctx, `SELECT id,url,title,finished,coalesce(book_id,''),version,CASE WHEN (SELECT kind FROM publications WHERE id=publication)='article' THEN body ELSE '' END,(SELECT json_group_array(book_id) FROM publication_history WHERE part=publication_parts.id) FROM publication_parts WHERE ordinal>=0 AND publication=? ORDER BY ordinal,id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var p Part
		var history string
		if err = rows.Scan(&p.ID, &p.URL, &p.Title, &p.Finished, &p.Book, &p.Version, &p.Body, &history); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(history), &p.History); err != nil {
			return nil, err
		}
		list[0].Parts = append(list[0].Parts, p)
	}
	return list, rows.Err()
}
func (s *Store) SavePublication(ctx context.Context, p Publication) (int64, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	now := time.Now().Unix()
	if p.ID == 0 {
		err = tx.QueryRowContext(ctx, `INSERT INTO publications(kind,title,url,selector,body_selector,checked) VALUES(?,?,?,?,?,?) RETURNING id`, p.Kind, p.Title, p.URL, p.Selector, p.BodySelector, now).Scan(&p.ID)
	} else {
		err = tx.QueryRowContext(ctx, `UPDATE publications SET title=?,url=?,selector=?,body_selector=?,paused=?,checked=?,issue=?,revision=revision+1 WHERE id=? AND revision=? AND kind=? RETURNING id`, p.Title, p.URL, p.Selector, p.BodySelector, p.Paused, now, p.Issue, p.ID, p.Revision, p.Kind).Scan(&p.ID)
	}
	if err != nil {
		return 0, err
	}
	if len(p.Parts) > 0 {
		if _, err = tx.ExecContext(ctx, "UPDATE publication_parts SET ordinal=-1 WHERE publication=?", p.ID); err != nil {
			return 0, err
		}
	}
	for i, c := range p.Parts {
		_, err = tx.ExecContext(ctx, `INSERT INTO publication_parts(publication,url,title,ordinal,body,finished) VALUES(?,?,?,?,?,coalesce((SELECT max(finished) FROM publication_parts WHERE publication=? AND title=? AND ordinal=-1),0))
 ON CONFLICT(publication,url) DO UPDATE SET title=excluded.title,ordinal=excluded.ordinal,
 version=version+(excluded.body<>'' AND body<>excluded.body),
 finished=CASE WHEN excluded.body<>'' AND body<>excluded.body THEN 0 ELSE finished END,
 book_id=CASE WHEN excluded.body<>'' AND body<>excluded.body THEN NULL ELSE book_id END,
 body=coalesce(nullif(excluded.body,''),body)`, p.ID, c.URL, c.Title, i, c.Body, p.ID, c.Title)
		if err != nil {
			return 0, err
		}
	}
	return p.ID, tx.Commit()
}
func (s *Store) RemovePublication(ctx context.Context, id int64) error {
	_, err := s.db.ExecContext(ctx, "DELETE FROM publications WHERE id=?", id)
	return err
}
func (s *Store) PublicationPart(ctx context.Context, id int64) (Part, Publication, error) {
	var c Part
	var p Publication
	err := s.db.QueryRowContext(ctx, `SELECT c.id,c.url,c.title,c.body,c.version,c.finished,coalesce(c.book_id,''),p.id,p.kind,p.title,p.body_selector FROM publication_parts c JOIN publications p ON p.id=c.publication AND c.ordinal>=0 WHERE c.ordinal>=0 AND c.id=?`, id).Scan(&c.ID, &c.URL, &c.Title, &c.Body, &c.Version, &c.Finished, &c.Book, &p.ID, &p.Kind, &p.Title, &p.BodySelector)
	return c, p, err
}
func (s *Store) UpdatePart(ctx context.Context, id int64, kind string, value string, version int64) error {
	query := map[string]string{"read": "finished=?", "book": "book_id=?", "text": "body=?,version=version+1,book_id=NULL,finished=0"}[kind]
	if query == "" {
		return errors.New("unknown action")
	}
	res, err := s.db.ExecContext(ctx, "UPDATE publication_parts SET "+query+" WHERE ordinal>=0 AND id=? AND version=?", value, id, version)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if n != 1 {
		return sql.ErrNoRows
	}
	return err
}
