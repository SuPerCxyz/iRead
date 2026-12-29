package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"iread/server/internal/auth"
)

type siyuanConfig struct{ url, token, notebook string }

func (c siyuanConfig) target() string {
	u, err := url.Parse(c.url)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Fragment != "" || u.RawQuery != "" || c.notebook == "" || c.token == "" {
		return ""
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "127.0.0.1" || u.Hostname() == "::1" || u.Hostname() == "localhost")) {
		return ""
	}
	return auth.HashToken(c.url + "\x00" + c.notebook + "\x00" + c.token)
}

func (s *Server) siyuanNotes(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if state := requestAuthFromContext(ctx); state == nil || state.session == nil {
		w.WriteHeader(403)
		return
	}
	cfg := s.siyuan
	target := cfg.target()
	current, err := s.store.SiyuanTarget(ctx)
	if err != nil {
		s.internalError(w, r, "读取授权失败", err)
		return
	}
	enabled := target != "" && target == current
	switch r.Method {
	case http.MethodGet:
	case http.MethodPut:
		var input struct {
			Enabled *bool `json:"enabled"`
		}
		if !readToolJSON(w, r, &input) {
			return
		}
		if input.Enabled == nil || *input.Enabled && target == "" {
			s.writeAPIError(w, r, 400, "invalid_request", "请检查思源服务器配置", nil)
			return
		}
		enabled = *input.Enabled
		current = ""
		if enabled {
			current = target
		}
		if err := s.store.SetSiyuanTarget(ctx, current); err != nil {
			s.internalError(w, r, "保存授权失败", err)
			return
		}
	case http.MethodPost:
		if !enabled {
			s.writeAPIError(w, r, 403, "forbidden", "请先启用思源授权", nil)
			return
		}
		s.sendSiyuan(w, r)
		return
	default:
		methodNotAllowed(w, r, "GET, PUT, POST")
		return
	}
	writeLibraryData(w, 200, map[string]any{"configured": target != "", "notebookId": cfg.notebook, "enabled": enabled})
}

func (s *Server) sendSiyuan(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Title    string   `json:"title"`
		Markdown string   `json:"markdown"`
		BookIDs  []string `json:"bookIds"`
	}
	if !readToolJSON(w, r, &input) {
		return
	}
	title := strings.TrimSpace(input.Title)
	if title == "" || title == "." || title == ".." || utf8.RuneCountInString(title) > 160 || strings.IndexFunc(title, unicode.IsControl) >= 0 || len(input.BookIDs) == 0 || len(input.BookIDs) > 1000 || strings.TrimSpace(input.Markdown) == "" {
		s.writeAPIError(w, r, 400, "invalid_request", "标题、书籍或正文无效", nil)
		return
	}
	for _, book := range input.BookIDs {
		if !validReaderID(book) {
			s.writeAPIError(w, r, 400, "invalid_request", "图书标识无效", nil)
			return
		}
		allowed, err := s.store.AuthorizeContentAccess(r.Context(), book, "siyuan")
		if err != nil || !allowed {
			s.writeAPIError(w, r, 403, "content_offline", "存在不允许发送的书籍", nil)
			return
		}
	}
	cfg := s.siyuan
	title = strings.NewReplacer("/", "／", "\\", "＼").Replace(title)
	payload, _ := json.Marshal(map[string]string{"notebook": cfg.notebook, "path": "/" + title, "markdown": input.Markdown})
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	current, err := s.store.SiyuanTarget(ctx)
	if err != nil || current == "" || current != cfg.target() {
		s.writeAPIError(w, r, 403, "forbidden", "思源授权已变更，请重新确认", nil)
		return
	}
	id := cfg.create(ctx, payload)
	if id == "" {
		s.writeAPIError(w, r, 502, "notes_unconfirmed", "未确认思源写入结果，请先核对目标笔记本再决定是否重试", nil)
		return
	}
	writeLibraryData(w, 200, map[string]string{"id": id})
}

func (c siyuanConfig) create(ctx context.Context, body []byte) string {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(c.url, "/")+"/api/filetree/createDocWithMd", bytes.NewReader(body))
	if err != nil {
		return ""
	}
	req.Header.Set("Authorization", "Token "+c.token)
	req.Header.Set("Content-Type", "application/json")
	client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return ""
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return ""
	}
	var response struct {
		Code *int
		Data string
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	if err != nil || json.Unmarshal(data, &response) != nil || response.Code == nil || *response.Code != 0 || len(response.Data) > 128 {
		return ""
	}
	return response.Data
}
