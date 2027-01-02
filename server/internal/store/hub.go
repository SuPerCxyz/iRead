package store

import (
	"context"
	"errors"
	"strings"
	"time"
)

type HubAction struct {
	Anchor     string `json:"anchor"`
	Kind       string `json:"kind"`
	Book       string `json:"book"`
	Work       string `json:"work"`
	Preferred  bool   `json:"preferred"`
	Minutes    int    `json:"minutes"`
	End        string `json:"end"`
	Annotation int64  `json:"annotation"`
	Days       int    `json:"days"`
}
type WorkEdition struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Format    string `json:"format"`
	Work      string `json:"work"`
	Preferred bool   `json:"preferred"`
}
type Plan struct {
	Book    string `json:"book"`
	Title   string `json:"title"`
	Minutes int    `json:"minutes"`
	End     string `json:"end"`
	Seconds int    `json:"seconds"`
}
type Review struct {
	ID    int64  `json:"id"`
	Book  string `json:"book"`
	Title string `json:"title"`
	Quote string `json:"quote"`
	Note  string `json:"note"`
}
type Hub struct {
	Plans   []Plan        `json:"plans"`
	Books   []WorkEdition `json:"books"`
	Reviews []Review      `json:"reviews"`
}

var hubZone = time.FixedZone("CST", 8*3600)
var ErrHubInput = errors.New("无效的计划、版本或回顾")

func (s *Store) UpdateHub(ctx context.Context, a HubAction, now time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if a.Book != "" {
		var ok int
		if err = tx.QueryRowContext(ctx, "SELECT 1 FROM books WHERE id=? AND id NOT IN (SELECT book_id FROM book_trash)", a.Book).Scan(&ok); err != nil {
			return ErrHubInput
		}
	}
	switch a.Kind {
	case "plan":
		if a.Minutes == 0 {
			_, err = tx.ExecContext(ctx, "DELETE FROM reading_plans WHERE scope=?", a.Book)
			break
		}
		if a.Minutes < 1 || a.Minutes > 1440 {
			return ErrHubInput
		}
		if a.End != "" {
			if _, e := time.Parse(time.DateOnly, a.End); e != nil {
				return ErrHubInput
			}
		}
		_, err = tx.ExecContext(ctx, "INSERT OR REPLACE INTO reading_plans VALUES (?,?,?)", a.Book, a.Minutes, a.End)
	case "edition":
		a.Work = strings.TrimSpace(a.Work)
		if a.Book == "" || len([]rune(a.Work)) > 200 {
			return ErrHubInput
		}
		if a.Work == "" {
			_, err = tx.ExecContext(ctx, "DELETE FROM edition_links WHERE book_id=?", a.Book)
			break
		}
		if a.Anchor != "" {
			for _, id := range []string{a.Anchor, a.Book} {
				var work string
				if err = tx.QueryRowContext(ctx, "SELECT coalesce(e.work,'') FROM active_books b LEFT JOIN edition_links e ON b.id=e.book_id WHERE b.id=?", id).Scan(&work); err != nil || (work != "" && work != a.Work) {
					return ErrHubInput
				}
				if _, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO edition_links VALUES(?,?,0)", id, a.Work); err != nil {
					return err
				}
			}
			break
		}
		if a.Preferred {
			if _, err = tx.ExecContext(ctx, "UPDATE edition_links SET preferred=0 WHERE work=?", a.Work); err != nil {
				return err
			}
		}
		_, err = tx.ExecContext(ctx, "INSERT OR REPLACE INTO edition_links VALUES(?,?,?)", a.Book, a.Work, a.Preferred)
	case "review":
		var valid bool
		if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM reading_annotations WHERE id=?)", a.Annotation).Scan(&valid); err != nil || !valid {
			return ErrHubInput
		}
		if a.Days != 0 && a.Days != 1 && a.Days != 7 {
			return ErrHubInput
		}
		_, err = tx.ExecContext(ctx, "INSERT OR REPLACE INTO review_schedule VALUES(?,?)", a.Annotation, now.In(hubZone).AddDate(0, 0, a.Days).Format(time.DateOnly))
	default:
		return ErrHubInput
	}
	if err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) ReadingHub(ctx context.Context, now time.Time, catalog bool) (Hub, error) {
	out := Hub{Plans: []Plan{}, Reviews: []Review{}, Books: []WorkEdition{}}
	day := now.In(hubZone).Format(time.DateOnly)
	rows, err := s.db.QueryContext(ctx, `SELECT p.scope,coalesce(b.display_title,'全部图书'),p.minutes,p.end_day,
 coalesce((SELECT sum(duration_seconds) FROM reading_sessions WHERE (p.scope='' OR book_id=p.scope) AND date(started_at,'+8 hours')=min(coalesce(nullif(p.end_day,''),?1),?1)),0)
 FROM reading_plans p LEFT JOIN books b ON b.id=p.scope WHERE (p.scope='' OR b.id IS NOT NULL) AND p.scope NOT IN (SELECT book_id FROM book_trash) ORDER BY p.scope`, day)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var p Plan
		if err = rows.Scan(&p.Book, &p.Title, &p.Minutes, &p.End, &p.Seconds); err != nil {
			return out, err
		}
		out.Plans = append(out.Plans, p)
	}
	if err = rows.Err(); err != nil {
		return out, err
	}
	rows, err = s.db.QueryContext(ctx, `SELECT a.id,b.id,b.display_title,a.quote,a.note FROM reading_annotations a
 JOIN books b ON b.id=a.book_id JOIN book_files f ON f.book_id=b.id AND a.file_version=f.sha256
 LEFT JOIN review_schedule r ON r.annotation=a.id WHERE a.quote<>'' AND coalesce(r.due,'')<=?
 AND b.id NOT IN (SELECT book_id FROM book_trash UNION SELECT book_id FROM private_books)
 ORDER BY (a.id*48271+cast(julianday(?) AS integer)*131071)%524287 LIMIT 5`, day, day)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var v Review
		if err = rows.Scan(&v.ID, &v.Book, &v.Title, &v.Quote, &v.Note); err != nil {
			return out, err
		}
		out.Reviews = append(out.Reviews, v)
	}
	if err = rows.Err(); err != nil || !catalog {
		return out, err
	}
	rows, err = s.db.QueryContext(ctx, `SELECT b.id,b.display_title,b.format,coalesce(e.work,''),coalesce(e.preferred,0)
 FROM books b LEFT JOIN edition_links e ON e.book_id=b.id WHERE b.id NOT IN (SELECT book_id FROM book_trash)
 ORDER BY e.work,e.preferred DESC,b.display_title`)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var e WorkEdition
		if err = rows.Scan(&e.ID, &e.Title, &e.Format, &e.Work, &e.Preferred); err != nil {
			return out, err
		}
		out.Books = append(out.Books, e)
	}
	return out, rows.Err()
}
