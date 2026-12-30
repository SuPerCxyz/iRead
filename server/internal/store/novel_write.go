package store

import (
	"context"
	"database/sql"
	"errors"
)

// 目录替换和手动补章共用事务。按 URL 而非排序号保留历史位置与标注。
func (s *Store) ImportNovel(ctx context.Context, id string, catalog NovelCatalog, refresh *NovelSource) (string, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	if !catalog.Manual {
		var allowed bool
		if err = tx.QueryRowContext(ctx, "SELECT offline=0 AND COALESCE((SELECT enabled FROM novel_sites WHERE site=?),1) FROM content_privacy WHERE singleton=1", catalog.Site).Scan(&allowed); err != nil {
			return "", err
		}
		if !allowed {
			return "", ErrNovelOffline
		}
	}
	now := novelNow()
	var src, owner, checked string
	err = tx.QueryRowContext(ctx, "SELECT id,novel_id,checked_at FROM novel_sources WHERE url=?", catalog.URL).Scan(&src, &owner, &checked)
	switch {
	case err != nil && !errors.Is(err, sql.ErrNoRows):
		return "", err
	case refresh != nil:
		if refresh.ID != src || owner != id || refresh.CheckedAt != checked {
			return "", ErrNovelConflict
		}
		_, err = tx.ExecContext(ctx, `UPDATE novel_sources SET title=?,author=?,partial=?,checked_at=?,last_error='' WHERE id=?`, catalog.Title, catalog.Author, catalog.Partial, now, src)
	case src != "":
		if owner != id || !catalog.Manual {
			return "", ErrNovelDuplicate
		}
		_, err = tx.ExecContext(ctx, `UPDATE novel_sources SET checked_at=?,last_error='' WHERE id=?`, now, src)
	default:
		src, err = newStoreID()
		if err != nil {
			return "", err
		}
		if id == "" {
			id, err = newStoreID()
			if err != nil {
				return "", err
			}
			_, err = tx.ExecContext(ctx, "INSERT INTO novels(id,title,author,summary,source_id,updated_at) VALUES(?,?,?,?,?,?)", id, catalog.Title, catalog.Author, catalog.Summary, src, now)
			if err != nil {
				return "", err
			}
		} else {
			var count int
			if err = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM novel_sources WHERE novel_id=?", id).Scan(&count); err != nil {
				return "", err
			}
			if count == 0 {
				return "", sql.ErrNoRows
			}
			if count >= 32 {
				return "", ErrNovelLimit
			}
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO novel_sources(id,novel_id,site,url,title,author,partial,manual,checked_at) VALUES(?,?,?,?,?,?,?,?,?)`, src, id, catalog.Site, catalog.URL, catalog.Title, catalog.Author, catalog.Partial, catalog.Manual, now)
	}
	if err != nil {
		return "", err
	}
	if err = mergeNovelEntries(ctx, tx, src, catalog); err != nil {
		return "", err
	}
	if _, err = tx.ExecContext(ctx, "UPDATE novels SET updated_at=? WHERE id=?", now, id); err != nil {
		return "", err
	}
	return id, tx.Commit()
}

func mergeNovelEntries(ctx context.Context, tx *sql.Tx, source string, catalog NovelCatalog) error {
	rows, err := tx.QueryContext(ctx, `SELECT c.id,c.url,c.ordinal,c.local_only OR EXISTS(SELECT 1 FROM novel_text t WHERE t.chapter_id=c.id AND t.manual=1)
 OR EXISTS(SELECT 1 FROM novel_marks m WHERE m.chapter_id=c.id) OR n.chapter_id=c.id
 FROM novel_chapters c JOIN novel_sources s ON s.id=c.source_id JOIN novels n ON n.id=s.novel_id
 WHERE c.source_id=? ORDER BY c.ordinal`, source)
	if err != nil {
		return err
	}
	defer rows.Close()
	type storedChapter struct {
		id      string
		ordinal int
	}
	entries := map[string]storedChapter{}
	var retained []string
	next := 0
	for rows.Next() {
		var old storedChapter
		var url string
		var keep bool
		if err = rows.Scan(&old.id, &url, &old.ordinal, &keep); err != nil {
			return err
		}
		entries[url] = old
		if old.ordinal >= next {
			next = old.ordinal + 1
		}
		if keep && old.ordinal >= 0 {
			retained = append(retained, url)
		}
	}
	if err = rows.Err(); err != nil {
		return err
	}
	// 不完整目录以补充为主。完整刷新时离开目录的手工章、标注和在读章节仍保留在末尾。
	merge := catalog.Manual || catalog.Partial
	if !merge {
		if _, err = tx.ExecContext(ctx, "UPDATE novel_chapters SET ordinal=-1 WHERE source_id=?", source); err != nil {
			return err
		}
		next = 0
	}
	stmt, err := tx.PrepareContext(ctx, `INSERT INTO novel_chapters(id,source_id,url,title,ordinal,locked,local_only) VALUES(?,?,?,?,?,?,?)
 ON CONFLICT(id) DO UPDATE SET title=excluded.title,ordinal=excluded.ordinal,locked=excluded.locked,local_only=excluded.local_only`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	for _, e := range catalog.Chapters {
		old, exists := entries[e.URL]
		delete(entries, e.URL)
		id := old.id
		if !exists {
			id, err = newStoreID()
			if err != nil {
				return err
			}
		}
		// 手工补入的 URL 不可触发联网。只有正式目录返回此章后，才可按原站状态请求。
		if !exists || old.ordinal < 0 || !catalog.Manual {
			ordinal := old.ordinal
			if !merge || !exists || ordinal < 0 {
				ordinal = next
				next++
			}
			if ordinal >= 20000 {
				return ErrNovelLimit
			}
			if _, err = stmt.ExecContext(ctx, id, source, e.URL, e.Title, ordinal, e.Locked, catalog.Manual); err != nil {
				return err
			}
		}
		if catalog.Manual && e.Text != "" {
			if err = putNovelText(ctx, tx, id, e.Text, true); err != nil {
				return err
			}
		}
	}
	if !merge {
		for _, url := range retained {
			if old, missing := entries[url]; missing {
				if next >= 20000 {
					return ErrNovelLimit
				}
				if _, err = tx.ExecContext(ctx, "UPDATE novel_chapters SET ordinal=?,local_only=1 WHERE id=?", next, old.id); err != nil {
					return err
				}
				next++
			}
		}
	}
	return nil
}

func (s *Store) SaveNovelText(ctx context.Context, id, chapter, text string, manual bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var ok int
	if err = tx.QueryRowContext(ctx, `SELECT 1 FROM novel_chapters c JOIN novel_sources s ON c.source_id=s.id
 WHERE c.id=? AND s.novel_id=? AND (? OR (c.locked=0 AND c.local_only=0 AND s.manual=0 AND (SELECT offline=0 FROM content_privacy WHERE singleton=1) AND COALESCE((SELECT enabled FROM novel_sites WHERE site=s.site),1)))`, chapter, id, manual).Scan(&ok); err != nil {
		return err
	}
	if err = putNovelText(ctx, tx, chapter, text, manual); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) DeleteNovel(ctx context.Context, id, source string, cache bool) error {
	if cache {
		_, err := s.db.ExecContext(ctx, `DELETE FROM novel_text WHERE manual=0 AND chapter_id IN (SELECT c.id FROM novel_chapters c JOIN novel_sources s ON c.source_id=s.id WHERE s.novel_id=?)`, id)
		return err
	}
	if source == "" {
		_, err := s.db.ExecContext(ctx, "DELETE FROM novels WHERE id=?", id)
		return err
	}
	res, err := s.db.ExecContext(ctx, `DELETE FROM novel_sources WHERE id=? AND novel_id=? AND id<>(SELECT source_id FROM novels WHERE id=?)`, source, id, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNovelCurrent
	}
	return nil
}

func (s *Store) SaveNovelProgress(ctx context.Context, id string, p NovelProgress) (NovelProgress, error) {
	stamp := novelNow()
	res, err := s.db.ExecContext(ctx, `UPDATE novels SET source_id=?,chapter_id=?,position=?,anchor=?,revision=revision+1,read_at=?,updated_at=?
 WHERE id=? AND revision=? AND EXISTS(SELECT 1 FROM novel_chapters c JOIN novel_sources s ON c.source_id=s.id
 WHERE s.novel_id=novels.id AND s.id=? AND c.id=? AND (s.id=novels.source_id OR EXISTS(SELECT 1 FROM novel_text WHERE chapter_id=c.id)))`, p.SourceID, p.ChapterID, p.Offset, p.Anchor, stamp, stamp, id, p.Revision, p.SourceID, p.ChapterID)
	if err != nil {
		return p, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		books, err := s.Novels(ctx, id)
		if err != nil {
			return p, err
		}
		current := books[0].Progress
		if current.Revision == p.Revision {
			return current, sql.ErrNoRows
		}
		if current.ChapterID == p.ChapterID && current.SourceID == p.SourceID && current.Anchor == p.Anchor && current.Offset == p.Offset {
			return current, nil
		}
		return current, ErrNovelConflict
	}
	p.Revision++
	p.UpdatedAt = stamp
	return p, nil
}

func (s *Store) NovelPrefs(ctx context.Context, id string, change *NovelPreferences) (NovelPreferences, error) {
	var result NovelPreferences
	if change != nil {
		err := s.db.QueryRowContext(ctx, "UPDATE novels SET prefs=?,prefs_revision=prefs_revision+1 WHERE id=? AND prefs_revision=? RETURNING prefs_revision", string(change.Value), id, change.Revision).Scan(&result.Revision)
		if err == nil {
			result.Value = change.Value
			return result, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return result, err
		}
	}
	var raw string
	err := s.db.QueryRowContext(ctx, "SELECT prefs_revision,prefs FROM novels WHERE id=?", id).Scan(&result.Revision, &raw)
	result.Value = []byte(raw)
	if err == nil && change != nil {
		err = ErrNovelConflict
	}
	return result, err
}
