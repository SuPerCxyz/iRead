package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"iread/server/internal/novelsource"
	"iread/server/internal/store"
)

type manualChapter struct {
	Title  string `json:"title"`
	URL    string `json:"url"`
	Locked bool   `json:"locked"`
	Text   string `json:"text"`
}

type manualNovel struct {
	Schema   int             `json:"schemaVersion"`
	URL      string          `json:"url"`
	Title    string          `json:"title"`
	Author   string          `json:"author"`
	Summary  string          `json:"summary"`
	Partial  bool            `json:"partial"`
	Chapters []manualChapter `json:"chapters"`
}

func validNovelString(v string, max int) bool {
	return !strings.ContainsAny(v, "\x00\ufffd") && utf8.RuneCountInString(v) <= max && strings.IndexFunc(v, func(r rune) bool { return unicode.Is(unicode.Co, r) }) < 0
}

// 原文只统一换行符，保留作者的全角缩进、空格和段间空行。
func normalizeNovelLines(v string) string {
	if strings.TrimSpace(v) == "" {
		return ""
	}
	return strings.ReplaceAll(strings.ReplaceAll(v, "\r\n", "\n"), "\r", "\n")
}

func checkNovelText(v string) error {
	if len(v) > 1<<20 || strings.TrimSpace(v) == "" {
		return errNovelIncomplete
	}
	if !validNovelString(v, 1<<20) {
		return novelsource.ErrEncoding
	}
	return nil
}

func parseManual(site, canonical string, m *manualNovel) (store.NovelCatalog, error) {
	c := store.NovelCatalog{Site: site, URL: canonical, Manual: true, Title: strings.TrimSpace(m.Title), Author: strings.TrimSpace(m.Author), Summary: strings.TrimSpace(m.Summary), Partial: m.Partial}
	other, entry, err := novelsource.Normalize(m.URL)
	if err != nil || other != site || entry != canonical || m.Schema != 1 || len(m.Chapters) == 0 || len(m.Chapters) > 20000 {
		return c, novelsource.ErrInvalid
	}
	if novelsource.ValidateChapter(site, canonical) {
		c.ChapterURL = canonical
		if site != "fanqie" {
			parent, err := novelsource.BookURL(site, canonical, nil, "")
			if err != nil {
				return c, err
			}
			c.URL = parent
		}
	}
	for _, item := range m.Chapters {
		text := normalizeNovelLines(item.Text)
		if text != "" {
			if err := checkNovelText(text); err != nil {
				return c, err
			}
		}
		c.Chapters = append(c.Chapters, store.NovelEntry{Title: strings.TrimSpace(item.Title), URL: item.URL, Text: text, Locked: item.Locked, Cached: text != ""})
	}
	return c, nil
}

func (s *Server) remoteCatalog(ctx context.Context, site, canonical string) (store.NovelCatalog, error) {
	c := store.NovelCatalog{Site: site, URL: canonical, Chapters: []store.NovelEntry{}}
	if novelsource.ValidateChapter(site, canonical) {
		c.ChapterURL = canonical
		var body []byte
		var ct string
		var err error
		if site == "fanqie" {
			body, ct, err = s.fetchNovel(ctx, site, canonical)
			if err != nil {
				return c, err
			}
		}
		c.URL, err = novelsource.BookURL(site, canonical, body, ct)
		if err != nil {
			return c, errNovelIncomplete
		}
	}
	load := func(raw string) (novelsource.Catalog, error) {
		body, ct, err := s.fetchNovel(ctx, site, raw)
		if err != nil {
			return novelsource.Catalog{}, err
		}
		page, err := novelsource.ParseCatalog(site, raw, body, ct)
		if errors.Is(err, novelsource.ErrInvalid) {
			err = errNovelIncomplete
		}
		return page, err
	}
	cat, err := load(c.URL)
	if err != nil {
		return c, err
	}
	if dir := novelsource.CatalogURL(site, c.URL); dir != "" && dir != c.URL {
		full, e := load(dir)
		if e != nil && (len(cat.Chapters) == 0 || !(errors.Is(e, errNovelIncomplete) || errors.Is(e, errNovelUnavailable))) {
			return c, e
		}
		if len(full.Chapters) == 0 {
			cat.Partial = true
		}
		if len(full.Chapters) > 0 {
			cat.Chapters = full.Chapters
			cat.Partial = full.Partial
		}
	}
	c.Title = cat.Title
	c.Author = cat.Author
	c.Summary = cat.Summary
	c.Partial = cat.Partial || len(cat.Chapters) == 0
	for _, item := range cat.Chapters {
		c.Chapters = append(c.Chapters, store.NovelEntry{Title: item.Title, URL: item.URL, Locked: item.Locked})
	}
	return c, nil
}

func (s *Server) novelCatalog(ctx context.Context, raw string, m *manualNovel) (store.NovelCatalog, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	site, canonical, err := novelsource.Normalize(raw)
	var c store.NovelCatalog
	if err != nil {
		return c, err
	}
	if m != nil {
		c, err = parseManual(site, canonical, m)
	} else {
		c, err = s.remoteCatalog(ctx, site, canonical)
	}
	if err != nil {
		return c, err
	}
	if c.Title == "" || !validNovelString(c.Title, 256) || !validNovelString(c.Author, 128) || !validNovelString(c.Summary, 4096) || len(c.Chapters) > 20000 {
		return c, errNovelIncomplete
	}
	seen := map[string]bool{}
	for i := range c.Chapters {
		entry := &c.Chapters[i]
		_, norm, e := novelsource.Normalize(entry.URL)
		if e != nil || entry.Title == "" || !validNovelString(entry.Title, 256) || !novelsource.SameBook(site, c.URL, norm) || seen[norm] {
			return c, novelsource.ErrInvalid
		}
		entry.URL = norm
		entry.Index = i
		seen[norm] = true
	}
	if c.ChapterURL != "" && !seen[c.ChapterURL] {
		return c, errNovelIncomplete
	}
	return c, nil
}

func (s *Server) novelImport(w http.ResponseWriter, r *http.Request) {
	var input struct {
		URL     string       `json:"url"`
		NovelID string       `json:"novelId"`
		Manual  *manualNovel `json:"manual"`
	}
	if !s.readNovel(w, r, &input, 16<<20) {
		return
	}
	var sources []store.NovelSource
	if input.NovelID != "" {
		books, err := s.store.Novels(r.Context(), input.NovelID)
		if err != nil {
			s.novelError(w, r, err, nil)
			return
		}
		sources = books[0].Sources
	}
	cat, err := s.novelCatalog(r.Context(), input.URL, input.Manual)
	if err != nil {
		s.novelError(w, r, err, nil)
		return
	}
	// 部分站点的详情和目录分属两个路径。按已校验的一一映射合并手动补章。
	if cat.Manual {
		for _, source := range sources {
			if source.Site == cat.Site && (source.URL == cat.URL || novelsource.CatalogURL(cat.Site, source.URL) == cat.URL || novelsource.CatalogURL(cat.Site, cat.URL) == source.URL) {
				cat.URL = source.URL
				break
			}
		}
	}
	if r.URL.Path == "/api/v1/novels/preview" {
		for i := range cat.Chapters {
			cat.Chapters[i].Text = ""
		}
		s.writeData(w, 200, cat)
		return
	}
	if len(cat.Chapters) == 0 {
		s.novelError(w, r, errNovelIncomplete, nil)
		return
	}
	id, err := s.store.ImportNovel(r.Context(), input.NovelID, cat, nil)
	if err != nil {
		s.novelError(w, r, err, nil)
		return
	}
	s.novelDetail(w, r, id)
}

func (s *Server) novelRefresh(w http.ResponseWriter, r *http.Request) {
	var input struct {
		SourceID string `json:"sourceId"`
	}
	if !s.readNovel(w, r, &input, 1024) {
		return
	}
	id := r.PathValue("id")
	ctx := r.Context()
	source, err := s.store.NovelSource(ctx, id, input.SourceID)
	if err != nil {
		s.novelError(w, r, err, nil)
		return
	}
	if source.Manual {
		s.novelError(w, r, errNovelManual, nil)
		return
	}
	cat, err := s.novelCatalog(ctx, source.URL, nil)
	if err == nil && len(cat.Chapters) == 0 {
		err = errNovelIncomplete
	}
	if err != nil {
		_, code, _ := novelFailure(err)
		_ = s.store.NovelRefreshError(ctx, id, source.ID, source.CheckedAt, code)
		s.novelError(w, r, err, nil)
		return
	}
	if _, err = s.store.ImportNovel(ctx, id, cat, &source); err != nil {
		s.novelError(w, r, err, nil)
		return
	}
	s.novelDetail(w, r, id)
}
