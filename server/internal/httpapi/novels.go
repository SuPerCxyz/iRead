package httpapi

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"iread/server/internal/novelsource"
	readersettings "iread/server/internal/reader/settings"
	"iread/server/internal/store"
)

type novelSite struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Enabled bool   `json:"enabled"`
}

var novelSites = []novelSite{{"ixdzs8", "爱下电子书", true}, {"69shuba", "69书吧", true}, {"piaotia", "飘天", true}, {"qidian", "起点", true}, {"fanqie", "番茄", true}, {"qimao", "七猫", true}, {"zongheng", "纵横", true}}

func (s *Server) registerNovels(m *http.ServeMux) {
	const root = "/api/v1/novels"
	m.HandleFunc("GET "+root, s.novelList)
	m.HandleFunc("POST "+root, s.novelImport)
	m.HandleFunc("POST "+root+"/preview", s.novelImport)

	m.HandleFunc("GET "+root+"/{id}", func(w http.ResponseWriter, r *http.Request) { s.novelDetail(w, r, r.PathValue("id")) })
	m.HandleFunc("POST "+root+"/{id}/refresh", s.novelRefresh)
	m.HandleFunc("GET "+root+"/{id}/sources/{source}/chapters", s.novelEntries)
	for _, path := range []string{"", "/cache", "/sources/{source}"} {
		m.HandleFunc("DELETE "+root+"/{id}"+path, s.novelDelete)
	}
	for _, method := range []string{"POST", "GET"} {
		m.HandleFunc(method+" "+root+"/{id}/chapters/{chapter}", s.novelChapter)
	}
	m.HandleFunc("PUT "+root+"/{id}/{key}", func(w http.ResponseWriter, r *http.Request) {
		if r.PathValue("id") == "sites" {
			s.novelSite(w, r)
			return
		}
		switch r.PathValue("key") {
		case "progress":
			s.novelProgress(w, r)
		case "preferences":
			s.novelPreferences(w, r)
		case "annotations":
			s.novelMarks(w, r)
		default:
			s.handleAPINotFound(w, r)
		}
	})
	m.HandleFunc("GET "+root+"/{id}/preferences", s.novelPreferences)
	m.HandleFunc("GET "+root+"/{id}/annotations", s.novelMarks)
	m.HandleFunc("DELETE "+root+"/{id}/annotations/{mark}", s.novelMarks)
}

func novelFailure(err error) (int, string, string) {
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return 404, "not_found", "找不到作品、书源或章节。"
	case errors.Is(err, novelsource.ErrHomepage):
		return 400, "novel_homepage", "请先在原站选择一本书。"
	case errors.Is(err, novelsource.ErrInvalid):
		return 422, "novel_unsupported", "请核对站点、作品和章节链接。"
	case errors.Is(err, novelsource.ErrRestricted):
		return 403, "novel_restricted", "原站拒绝访问，请在原站确认阅读权限。"
	case errors.Is(err, novelsource.ErrVerification):
		return 403, "novel_verification", "原站要求验证。请用浏览器打开原站，手动导入有权保存的可见内容。"
	case errors.Is(err, novelsource.ErrEncoding):
		return 422, "novel_encoding", "编码或字形异常，请手动提供可读文本。"
	case errors.Is(err, errNovelUnavailable):
		return 502, "novel_unavailable", "无法连接原站或响应不可用。"
	case errors.Is(err, errNovelIncomplete):
		return 422, "novel_incomplete", "内容不完整或过大，请核对原站。"
	case errors.Is(err, errNovelManual):
		return 422, "novel_manual", "请手动补充可读的目录或章节。"
	case errors.Is(err, store.ErrNovelOffline):
		return 403, "novel_offline", "仅使用本地内容。如需联网，请在设置的内容服务联网权限中关闭离线模式。"
	case errors.Is(err, errNovelDisabled):
		return 403, "novel_disabled", "该站点已停用。"
	case errors.Is(err, errNovelUncached):
		return 404, "novel_uncached", "本章尚未缓存。"
	case errors.Is(err, errNovelBusy):
		return 429, "novel_busy", "请求频繁，请稍后重试。"
	case errors.Is(err, store.ErrNovelDuplicate):
		return 409, "novel_duplicate", "该来源已在书架。"
	case errors.Is(err, store.ErrNovelCurrent):
		return 409, "novel_current", "请先切换到其他来源。"
	case errors.Is(err, store.ErrNovelLimit):
		return 422, "novel_limit", "已达到来源或章节上限。"
	case errors.Is(err, store.ErrNovelConflict):
		return 409, "novel_conflict", "记录已变化，请核对后再试。"
	default:
		return 500, "internal_error", "读取或保存网络小说失败。"
	}
}

func (s *Server) novelError(w http.ResponseWriter, r *http.Request, err error, current any) {
	status, code, message := novelFailure(err)
	var details any
	if errors.Is(err, store.ErrNovelConflict) && current != nil {
		switch current.(type) {
		case store.NovelProgress:
			code = "progress_conflict"
		case store.NovelPreferences:
			code = "preferences_conflict"
		case store.NovelMark:
			code = "annotation_conflict"
		}
		details = map[string]any{"current": current}
	}
	s.writeAPIError(w, r, status, code, message, details)
}

func (s *Server) readNovel(w http.ResponseWriter, r *http.Request, out any, max int64) bool {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, max))
	if err != nil || !utf8.Valid(body) || decodeStrictJSON(body, out) != nil || !strings.HasPrefix(strings.TrimSpace(string(body)), "{") {
		s.writeAPIError(w, r, 400, "invalid_request", "提交内容无效或过大。", nil)
		return false
	}
	return true
}

func (s *Server) novelList(w http.ResponseWriter, r *http.Request) {
	books, err := s.store.Novels(r.Context(), "")
	sites := append([]novelSite{}, novelSites...)
	for i := range sites {
		if err != nil {
			break
		}
		sites[i].Enabled, err = s.store.NovelEnabled(r.Context(), sites[i].ID)
	}
	if err != nil {
		s.novelError(w, r, err, nil)
		return
	}
	s.writeData(w, 200, map[string]any{"items": books, "sites": sites})
}

func (s *Server) novelSite(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Enabled *bool `json:"enabled"`
	}
	if !s.readNovel(w, r, &input, 1024) {
		return
	}
	for _, site := range novelSites {
		if site.ID == r.PathValue("key") && input.Enabled != nil {
			site.Enabled = *input.Enabled
			if err := s.store.SetNovelEnabled(r.Context(), site.ID, site.Enabled); err != nil {
				s.novelError(w, r, err, nil)
				return
			}
			s.writeData(w, 200, site)
			return
		}
	}
	s.writeValidationError(w, r, nil)
}

func (s *Server) novelDetail(w http.ResponseWriter, r *http.Request, id string) {
	items, err := s.store.Novels(r.Context(), id)
	if err != nil {
		s.novelError(w, r, err, nil)
		return
	}
	s.writeData(w, 200, items[0])
}

func (s *Server) novelEntries(w http.ResponseWriter, r *http.Request) {
	entries, err := s.store.NovelEntries(r.Context(), r.PathValue("id"), r.PathValue("source"))
	if err != nil {
		s.novelError(w, r, err, nil)
		return
	}
	s.writeData(w, 200, map[string]any{"items": entries})
}

func (s *Server) novelDelete(w http.ResponseWriter, r *http.Request) {
	err := s.store.DeleteNovel(r.Context(), r.PathValue("id"), r.PathValue("source"), strings.HasSuffix(r.URL.Path, "/cache") && r.PathValue("source") == "")
	if err != nil {
		s.novelError(w, r, err, nil)
		return
	}
	s.writeData(w, 200, map[string]bool{"ok": true})
}

func (s *Server) novelChapter(w http.ResponseWriter, r *http.Request) {
	id, cid := r.PathValue("id"), r.PathValue("chapter")
	ctx, cancel := context.WithTimeout(r.Context(), 24*time.Second)
	defer cancel()
	entry, src, err := s.store.NovelChapter(ctx, id, cid)
	if err != nil {
		s.novelError(w, r, err, nil)
		return
	}
	if r.Method != http.MethodPost {
		if !entry.Cached {
			s.novelError(w, r, errNovelUncached, nil)
			return
		}
		s.writeData(w, 200, entry)
		return
	}
	var input struct {
		Text *string `json:"text"`
	}
	if !s.readNovel(w, r, &input, 2<<20) {
		return
	}
	var text string
	switch {
	case input.Text != nil:
		text = normalizeNovelLines(*input.Text)
		err = checkNovelText(text)
	case entry.Cached:
		s.writeData(w, 200, entry)
		return
	case entry.Locked:
		err = novelsource.ErrRestricted
	case src.Manual:
		err = errNovelManual
	default:
		text, err = s.novelText(ctx, src.Site, src.URL, entry.URL)
	}
	if err == nil {
		err = s.store.SaveNovelText(ctx, id, cid, text, input.Text != nil)
	}
	if err == nil {
		entry, _, err = s.store.NovelChapter(ctx, id, cid)
	}
	if err != nil {
		s.novelError(w, r, err, nil)
		return
	}
	s.writeData(w, 200, entry)
}

func (s *Server) novelProgress(w http.ResponseWriter, r *http.Request) {
	var input struct {
		SourceID  string   `json:"sourceId"`
		ChapterID string   `json:"chapterId"`
		Offset    *float64 `json:"offset"`
		Anchor    string   `json:"anchor"`
		Revision  *int64   `json:"baseRevision"`
	}
	if !s.readNovel(w, r, &input, 8192) {
		return
	}
	if input.Revision == nil || *input.Revision < 0 || input.Offset == nil || *input.Offset < 0 || *input.Offset > 1 || !validNovelString(input.Anchor, 512) {
		s.writeValidationError(w, r, nil)
		return
	}
	p, err := s.store.SaveNovelProgress(r.Context(), r.PathValue("id"), store.NovelProgress{SourceID: input.SourceID, ChapterID: input.ChapterID, Offset: *input.Offset, Anchor: input.Anchor, Revision: *input.Revision})
	if err != nil {
		s.novelError(w, r, err, p)
		return
	}
	s.writeData(w, 200, p)
}

// 逐字段校验，避免一个类型错误的偏好导致所有设备打开阅读器失败。
func validNovelPreferences(raw json.RawMessage) bool {
	var fields map[string]json.RawMessage
	if len(raw) > 64<<10 || json.Unmarshal(raw, &fields) != nil || fields == nil {
		return false
	}
	for key, value := range fields {
		if string(value) == "null" {
			return false
		}
		switch key {
		case "autoUpdate":
			var enabled bool
			if json.Unmarshal(value, &enabled) != nil {
				return false
			}
		case "conversion":
			var mode string
			if json.Unmarshal(value, &mode) != nil || mode != "original" && mode != "cn" && mode != "t" {
				return false
			}
		case "reflow":
			if _, err := readersettings.ParseOverrides([]byte(`{"reflow":` + string(value) + "}")); err != nil {
				return false
			}
		case "replacements":
			var rules string
			if json.Unmarshal(value, &rules) != nil || !validNovelString(rules, 6000) {
				return false
			}
			count := 0
			for _, line := range strings.Split(rules, "\n") {
				if strings.TrimSpace(line) == "" {
					continue
				}
				count++
				a, b, ok := strings.Cut(line, "=>")
				a, b = strings.TrimSpace(a), strings.TrimSpace(b)
				if count > 32 || !ok || a == "" || !validNovelString(a, 120) || !validNovelString(b, 120) {
					return false
				}
			}
		default:
			return false
		}
	}
	return true
}

func (s *Server) novelPreferences(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Value    json.RawMessage `json:"value"`
		Revision *int64          `json:"baseRevision"`
	}
	var change *store.NovelPreferences
	if r.Method == http.MethodPut {
		if !s.readNovel(w, r, &input, 66<<10) {
			return
		}
		if input.Revision == nil || *input.Revision < 0 || !validNovelPreferences(input.Value) {
			s.writeValidationError(w, r, nil)
			return
		}
		change = &store.NovelPreferences{Revision: *input.Revision, Value: input.Value}
	}
	result, err := s.store.NovelPrefs(r.Context(), r.PathValue("id"), change)
	if err != nil {
		s.novelError(w, r, err, result)
		return
	}
	s.writeData(w, 200, result)
}

func (s *Server) novelMarks(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if r.Method == http.MethodGet {
		items, err := s.store.NovelMarks(r.Context(), id)
		if err != nil {
			s.novelError(w, r, err, nil)
			return
		}
		s.writeData(w, 200, map[string]any{"items": items})
		return
	}
	var m store.NovelMark
	remove := r.Method == http.MethodDelete
	if remove {
		rev, err := strconv.ParseInt(r.URL.Query().Get("baseRevision"), 10, 64)
		if err != nil || rev < 1 {
			s.writeValidationError(w, r, nil)
			return
		}
		m.ID = r.PathValue("mark")
		m.Revision = rev
	} else {
		var input struct {
			ID        string   `json:"id"`
			ChapterID string   `json:"chapterId"`
			Kind      string   `json:"kind"`
			Offset    *float64 `json:"offset"`
			Quote     string   `json:"quote"`
			Note      string   `json:"note"`
			Color     string   `json:"color"`
			Revision  *int64   `json:"baseRevision"`
		}
		if !s.readNovel(w, r, &input, 128<<10) {
			return
		}
		if input.Revision == nil || *input.Revision < 0 || input.Offset == nil || *input.Offset < 0 || *input.Offset > 1 ||
			!validNovelString(input.Quote, 8192) || !validNovelString(input.Note, 8192) ||
			!(input.Color == "yellow" || input.Color == "green" || input.Color == "pink" || input.Color == "blue") ||
			!(input.Kind == "bookmark" || input.Kind == "highlight" && strings.TrimSpace(input.Quote) != "" || input.Kind == "note" && strings.TrimSpace(input.Note) != "") {
			s.writeValidationError(w, r, nil)
			return
		}
		m = store.NovelMark{ID: input.ID, ChapterID: input.ChapterID, Kind: input.Kind, Offset: *input.Offset, Quote: input.Quote, Note: input.Note, Color: input.Color, Revision: *input.Revision}
	}
	saved, err := s.store.ChangeNovelMark(r.Context(), id, m, remove)
	if err != nil {
		s.novelError(w, r, err, saved)
		return
	}
	if remove {
		s.writeData(w, 200, map[string]bool{"ok": true})
	} else {
		s.writeData(w, 200, saved)
	}
}
