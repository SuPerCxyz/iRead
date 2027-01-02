package httpapi

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"iread/server/internal/library"
	"iread/server/internal/publications"
	"iread/server/internal/store"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type publicationAction struct {
	Action  string            `json:"action"`
	Source  store.Publication `json:"source"`
	Parts   []int64           `json:"parts"`
	Text    string            `json:"text"`
	Confirm bool              `json:"confirm"`
}

func (s *Server) networkAllowed(ctx context.Context) bool {
	offline, err := s.store.ContentPrivacy(ctx, "")
	return err == nil && !offline
}
func (s *Server) refreshPublication(ctx context.Context, p store.Publication) (int64, error) {
	if !s.networkAllowed(ctx) {
		return 0, publications.ErrSource
	}
	title, parts, err := s.fetchPublic.Directory(ctx, p)
	if err != nil {
		return 0, err
	}
	if p.Title == "" {
		p.Title = title
	}
	if p.Title == "" {
		u, _ := url.Parse(p.URL)
		p.Title = u.Host
	}
	if p.Kind == "article" {
		parts[0].Title = p.Title
	}
	p.Issue = ""
	p.Parts = parts
	return s.store.SavePublication(ctx, p)
}
func (s *Server) StartUpdates(ctx context.Context) func() {
	ctx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		timer := time.NewTimer(time.Minute)
		defer timer.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-timer.C:
			}
			list, err := s.store.Publications(ctx, 0)
			if err == nil && s.networkAllowed(ctx) {
				for _, p := range list {
					if ctx.Err() != nil {
						return
					}
					if p.Kind == "source" || p.Kind == "article" || p.Paused || time.Since(time.Unix(p.Checked, 0)) < time.Hour {
						continue
					}
					if _, err := s.refreshPublication(ctx, p); err != nil {
						p.Issue = "更新失败，请检查来源"
						_, _ = s.store.SavePublication(ctx, p)
					}
					select {
					case <-ctx.Done():
						return
					case <-time.After(2 * time.Second):
					}
				}
			}
			timer.Reset(10 * time.Minute)
		}
	}()
	return func() { cancel(); <-done }
}
func (s *Server) publicationAPI(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	w.Header().Set("Cache-Control", "no-store")
	fail := func(msg string) { s.writeAPIError(w, r, 400, "invalid_request", msg, nil) }
	if r.Method == "GET" {
		id, _ := strconv.ParseInt(r.URL.Query().Get("id"), 10, 64)
		result, err := s.store.Publications(ctx, id)
		if err != nil {
			fail("找不到来源")
			return
		}
		s.writeData(w, 200, result)
		return
	}
	if r.Method != "POST" {
		fail("只支持读取和更新")
		return
	}
	var a publicationAction
	raw, err := readReaderJSON(w, r)
	if !err {
		return
	}
	if decodeStrictJSON(raw, &a) != nil {
		fail("请检查输入内容")
		return
	}
	control := http.NewResponseController(w)
	_ = control.SetWriteDeadline(time.Now().Add(6 * time.Minute))
	defer control.SetWriteDeadline(time.Time{})
	limited, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	ctx = limited
	result, e := s.changePublication(ctx, a)
	if e != nil {
		if errors.Is(e, publications.ErrSource) {
			fail(e.Error())
		} else {
			fail("操作失败，请检查是否重复、已被修改或未授权，再刷新重试")
		}
		return
	}
	s.writeData(w, 200, result)
}
func (s *Server) changePublication(ctx context.Context, a publicationAction) (any, error) {
	p := a.Source
	p.Parts = nil
	p.Issue = ""
	invalid := store.ErrHubInput
	if a.Action == "delete" {
		return true, s.store.RemovePublication(ctx, p.ID)
	}
	if a.Action == "cache" || a.Action == "read" || a.Action == "edit" || a.Action == "export" {
		return s.cacheParts(ctx, a)
	}
	if a.Action == "search" {
		if !s.networkAllowed(ctx) || len(a.Text) > 200 || a.Text == "" {
			return nil, invalid
		}
		srcs, err := s.store.Publications(ctx, 0)
		if err != nil {
			return nil, err
		}
		type hit struct {
			store.Part
			Source       string `json:"source"`
			Selector     string `json:"selector"`
			BodySelector string `json:"bodySelector"`
		}
		hits := []hit{}
		seen := map[string]bool{}
		attempted, successful := 0, 0
		for _, src := range srcs {
			if src.Kind != "source" || src.Paused {
				continue
			}
			attempted++
			src.URL = strings.ReplaceAll(src.URL, "{q}", url.QueryEscape(a.Text))
			_, links, e := s.fetchPublic.Directory(ctx, store.Publication{URL: src.URL, Kind: "search"})
			if e != nil {
				continue
			}
			successful++
			for _, l := range links {
				if !seen[l.URL] && len(hits) < 100 {
					hits = append(hits, hit{l, src.Title, src.Selector, src.BodySelector})
					seen[l.URL] = true
				}
			}
		}
		if attempted > 0 && successful == 0 {
			return nil, publications.ErrSource
		}
		return hits, nil
	}
	u, err := url.Parse(p.URL)
	if err != nil || u.Hostname() == "" || u.User != nil || (u.Scheme != "http" && u.Scheme != "https") || len(p.URL) > 4096 || len(p.Title) > 1024 || len(p.Selector)+len(p.BodySelector) > 300 {
		return nil, invalid
	}
	if a.Action == "pause" {
		return s.store.SavePublication(ctx, p)
	}
	if a.Action != "save" {
		return nil, invalid
	}
	if p.Kind == "source" {
		if !strings.Contains(p.URL, "{q}") || p.Title == "" {
			return nil, invalid
		}
		return s.store.SavePublication(ctx, p)
	}
	if p.Kind == "article" && strings.TrimSpace(a.Text) != "" {
		if p.Title == "" {
			p.Title = u.Host
		}
		p.Parts = []store.Part{{URL: p.URL, Title: p.Title, Body: a.Text}}
		return s.store.SavePublication(ctx, p)
	}
	return s.refreshPublication(ctx, p)
}
func (s *Server) cacheParts(ctx context.Context, a publicationAction) (any, error) {
	if len(a.Parts) == 0 || len(a.Parts) > 500 || (len(a.Parts) > 1 && a.Action != "export") {
		return nil, store.ErrHubInput
	}
	var parts []store.Part
	var payload []byte
	var total int
	var err error
	title := a.Source.Title
	if a.Action == "cache" {
		title = ""
	}
	ext := "epub"
	for _, id := range a.Parts {
		c, p, e := s.store.PublicationPart(ctx, id)
		if e != nil {
			return nil, e
		}
		if a.Action == "read" {
			value := "0"
			if a.Confirm {
				value = "1"
			}
			return true, s.store.UpdatePart(ctx, id, "read", value, c.Version)
		}
		if a.Action == "edit" && p.Kind == "article" && strings.TrimSpace(a.Text) != "" {
			return true, s.store.UpdatePart(ctx, id, "text", a.Text, c.Version)
		}
		if a.Action == "cache" && c.Book != "" && p.Kind != "docs" {
			return c.Book, nil
		}
		if a.Action == "export" && !a.Confirm {
			return nil, store.ErrHubInput
		}
		if title == "" {
			title = p.Title
			if p.Title != c.Title {
				title += " · " + c.Title
			}
		}
		if p.Kind == "comic" {
			if len(a.Parts) > 1 || !s.networkAllowed(ctx) {
				return nil, store.ErrHubInput
			}
			payload, err = s.fetchPublic.Comic(ctx, c.URL, p.BodySelector)
			ext = "cbz"
			if err != nil {
				return nil, err
			}
		} else if c.Body == "" || p.Kind == "docs" && a.Action == "cache" {
			if !s.networkAllowed(ctx) {
				return nil, store.ErrHubInput
			}
			data, e := s.fetchPublic.Text(ctx, c.URL, p.BodySelector)
			if e != nil {
				return nil, e
			}
			if c.Body == data.Body && c.Book != "" {
				return c.Book, nil
			}
			if c.Body != data.Body {
				if e = s.store.UpdatePart(ctx, id, "text", data.Body, c.Version); e != nil {
					return nil, e
				}
				c.Body = data.Body
				c.Version++
			}
		}
		total += len(c.Body)
		if total > 24<<20 {
			return nil, store.ErrHubInput
		}
		parts = append(parts, c)
	}
	if ext == "epub" {
		var fetch publications.Fetcher
		if s.networkAllowed(ctx) {
			fetch = s.fetchPublic
		}
		payload, err = fetch.EPUB(ctx, title, parts)
		if err != nil {
			return nil, err
		}
	}
	name := []rune(strings.NewReplacer("/", "-", "\\", "-", "\n", " ").Replace(title))
	if len(name) > 70 {
		name = name[:70]
	}
	service := s.libraryHandlers.service
	intent, _, fault := service.CreateUploadIntent(ctx, "publication-"+rand.Text(), string(name)+"."+ext, int64(len(payload)))
	if fault != nil {
		return nil, fmt.Errorf("intent: %v", fault)
	}
	out, fault := service.UploadContent(ctx, library.UploadContentInput{UploadID: intent.ID, ContentLength: int64(len(payload)), ContentType: "application/octet-stream", Body: bytes.NewReader(payload)})
	if fault != nil {
		return nil, fmt.Errorf("upload: %v", fault)
	}
	id := out.BookID
	if id == nil {
		id = out.DuplicateOfBookID
	}
	if id == nil {
		return nil, store.ErrHubInput
	}
	if a.Action == "cache" {
		err = s.store.UpdatePart(ctx, parts[0].ID, "book", *id, parts[0].Version)
	}
	return *id, err
}
