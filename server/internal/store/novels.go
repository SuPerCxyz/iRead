package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"
)

type Novel struct {
	ID        string        `json:"id"`
	Title     string        `json:"title"`
	Author    string        `json:"author"`
	Summary   string        `json:"summary"`
	SourceID  string        `json:"sourceId"`
	Sources   []NovelSource `json:"sources"`
	Progress  NovelProgress `json:"progress"`
	UpdatedAt string        `json:"updatedAt"`
}

type NovelSource struct {
	ID          string `json:"id"`
	Site        string `json:"site"`
	URL         string `json:"url"`
	Title       string `json:"title"`
	Author      string `json:"author"`
	Count       int    `json:"count"`
	Partial     bool   `json:"partial"`
	Manual      bool   `json:"manual"`
	CheckedAt   string `json:"checkedAt"`
	LastError   string `json:"lastError"`
	LatestTitle string `json:"latestTitle"`
}

type NovelProgress struct {
	SourceID  string  `json:"sourceId"`
	ChapterID string  `json:"chapterId"`
	Offset    float64 `json:"offset"`
	Anchor    string  `json:"anchor"`
	Revision  int64   `json:"revision"`
	UpdatedAt string  `json:"updatedAt"`
}

type NovelEntry struct {
	ID     string `json:"id,omitempty"`
	Title  string `json:"title"`
	URL    string `json:"url"`
	Index  int    `json:"index"`
	Locked bool   `json:"locked"`
	Cached bool   `json:"cached"`
	Text   string `json:"text,omitempty"`
	Hash   string `json:"hash,omitempty"`
}

type NovelCatalog struct {
	Site       string       `json:"site"`
	URL        string       `json:"url"`
	Title      string       `json:"title"`
	Author     string       `json:"author"`
	Summary    string       `json:"summary"`
	Partial    bool         `json:"partial"`
	Chapters   []NovelEntry `json:"chapters"`
	ChapterURL string       `json:"chapterUrl"`
	Manual     bool         `json:"-"`
}

type NovelPreferences struct {
	Revision int64           `json:"revision"`
	Value    json.RawMessage `json:"value"`
}

var (
	ErrNovelDuplicate = errors.New("novel duplicate")
	ErrNovelCurrent   = errors.New("novel current source")
	ErrNovelConflict  = errors.New("novel conflict")
	ErrNovelOffline   = errors.New("novel access disabled")
	ErrNovelLimit     = errors.New("novel limit")
)

func (s *Store) NovelEnabled(ctx context.Context, site string) (bool, error) {
	var enabled bool
	err := s.db.QueryRowContext(ctx, "SELECT COALESCE((SELECT enabled FROM novel_sites WHERE site=?),1)", site).Scan(&enabled)
	return enabled, err
}

func (s *Store) SetNovelEnabled(ctx context.Context, site string, enabled bool) error {
	_, err := s.db.ExecContext(ctx, "INSERT INTO novel_sites VALUES(?,?) ON CONFLICT(site) DO UPDATE SET enabled=excluded.enabled", site, enabled)
	return err
}

func (s *Store) Novels(ctx context.Context, id string) ([]Novel, error) {
	items := []Novel{}
	rows, err := s.db.QueryContext(ctx, `SELECT n.id,n.title,n.author,n.summary,n.source_id,n.updated_at,n.chapter_id,n.position,n.anchor,n.revision,n.read_at,
 s.id,s.site,s.url,s.title,s.author,s.partial,s.manual,s.checked_at,s.last_error,
 (SELECT count(*) FROM novel_chapters c WHERE c.source_id=s.id AND ordinal>=0),
 COALESCE((SELECT title FROM novel_chapters c WHERE c.source_id=s.id AND ordinal>=0 ORDER BY ordinal DESC LIMIT 1),'')
 FROM novels n JOIN novel_sources s ON n.id=s.novel_id WHERE ?='' OR n.id=? ORDER BY n.updated_at DESC,n.id,s.rowid`, id, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var n Novel
		var src NovelSource
		p := &n.Progress
		if err := rows.Scan(&n.ID, &n.Title, &n.Author, &n.Summary, &n.SourceID, &n.UpdatedAt, &p.ChapterID, &p.Offset, &p.Anchor, &p.Revision, &p.UpdatedAt, &src.ID, &src.Site, &src.URL, &src.Title, &src.Author, &src.Partial, &src.Manual, &src.CheckedAt, &src.LastError, &src.Count, &src.LatestTitle); err != nil {
			return nil, err
		}
		p.SourceID = n.SourceID
		if len(items) == 0 || items[len(items)-1].ID != n.ID {
			items = append(items, n)
		}
		item := &items[len(items)-1]
		item.Sources = append(item.Sources, src)
	}
	if err = rows.Err(); err == nil && id != "" && len(items) == 0 {
		err = sql.ErrNoRows
	}
	return items, err
}

func (s *Store) NovelSource(ctx context.Context, id, source string) (NovelSource, error) {
	var result NovelSource
	err := s.db.QueryRowContext(ctx, "SELECT id,site,url,manual,checked_at FROM novel_sources WHERE id=? AND novel_id=?", source, id).Scan(&result.ID, &result.Site, &result.URL, &result.Manual, &result.CheckedAt)
	return result, err
}

func (s *Store) NovelRefreshError(ctx context.Context, id, source, checked, code string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE novel_sources SET last_error=? WHERE id=? AND novel_id=? AND checked_at=?`, code, source, id, checked)
	return err
}

func (s *Store) NovelEntries(ctx context.Context, id, source string) ([]NovelEntry, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT c.id,c.title,c.url,c.ordinal,c.locked,EXISTS(SELECT 1 FROM novel_text t WHERE t.chapter_id=c.id)
 FROM novel_chapters c JOIN novel_sources s ON c.source_id=s.id WHERE s.novel_id=? AND s.id=? AND c.ordinal>=0 ORDER BY c.ordinal`, id, source)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	entries := []NovelEntry{}
	for rows.Next() {
		var e NovelEntry
		if err := rows.Scan(&e.ID, &e.Title, &e.URL, &e.Index, &e.Locked, &e.Cached); err != nil {
			return nil, err
		}
		entries = append(entries, e)
	}
	if len(entries) == 0 && rows.Err() == nil {
		return nil, sql.ErrNoRows
	}
	return entries, rows.Err()
}

func (s *Store) NovelChapter(ctx context.Context, id, chapter string) (NovelEntry, NovelSource, error) {
	var e NovelEntry
	var src NovelSource
	err := s.db.QueryRowContext(ctx, `SELECT c.id,c.title,c.url,c.ordinal,c.locked,COALESCE(t.body,''),COALESCE(t.hash,''),s.id,s.site,s.url,s.manual OR c.local_only
 FROM novel_chapters c JOIN novel_sources s ON c.source_id=s.id LEFT JOIN novel_text t ON t.chapter_id=c.id WHERE s.novel_id=? AND c.id=?`, id, chapter).Scan(&e.ID, &e.Title, &e.URL, &e.Index, &e.Locked, &e.Text, &e.Hash, &src.ID, &src.Site, &src.URL, &src.Manual)
	e.Cached = e.Hash != ""
	return e, src, err
}

func novelNow() string { return time.Now().UTC().Format(time.RFC3339Nano) }

func novelHash(body string) string { h := sha256.Sum256([]byte(body)); return hex.EncodeToString(h[:]) }

func putNovelText(ctx context.Context, tx *sql.Tx, chapter, body string, manual bool) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO novel_text(chapter_id,body,hash,manual) VALUES(?,?,?,?)
 ON CONFLICT(chapter_id) DO UPDATE SET body=excluded.body,hash=excluded.hash,manual=excluded.manual WHERE excluded.manual=1 OR novel_text.manual=0`, chapter, body, novelHash(body), manual)
	return err
}
