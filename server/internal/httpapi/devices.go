package httpapi

import (
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"iread/server/internal/auth"
	"iread/server/internal/store"
)

// KOReader 登录插件固定发送该格式。数据库只保存随机设备凭证转换后的二次摘要。
func koUserKey(password string) string {
	sum := md5.Sum([]byte(password))
	return hex.EncodeToString(sum[:])
}

type koPosition struct {
	Document   string   `json:"document"`
	Progress   any      `json:"progress"`
	Percentage *float64 `json:"percentage"`
	Device     string   `json:"device"`
	DeviceID   string   `json:"device_id"`
	Timestamp  int64    `json:"timestamp"`
}

func (p koPosition) valid() bool {
	if !validReaderID(p.Document) || p.Percentage == nil || *p.Percentage < 0 || *p.Percentage > 1 || len(p.Device) > 256 || len(p.DeviceID) > 256 {
		return false
	}
	switch v := p.Progress.(type) {
	case string:
		return v != "" && len(v) <= 4096
	case float64:
		return v >= 0 && v <= 1e8 && v == float64(int(v))
	}
	return false
}

func (s *Server) koSync(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	ctx := r.Context()
	id := r.Header.Get("X-Auth-User")
	digest, err := s.store.DeviceDigest(ctx, id, "koreader")
	if err != nil || digest == "" || !auth.TokenMatches(r.Header.Get("X-Auth-Key"), digest) {
		writeJSON(w, 401, map[string]string{"message": "Unauthorized"})
		return
	}
	if offline, err := s.store.ContentPrivacy(ctx, ""); err != nil || offline {
		writeJSON(w, 403, map[string]string{"message": "Offline"})
		return
	}
	switch {
	case r.URL.Path == "/kosync/users/auth" && r.Method == http.MethodGet:
		writeJSON(w, 200, map[string]string{"authorized": "OK"})
	case r.Method == http.MethodGet && validReaderID(r.PathValue("document")):
		doc := r.PathValue("document")
		items, err := s.store.KOProgress(ctx, id, doc)
		if err != nil {
			s.internalError(w, r, "读取设备进度失败", err)
			return
		}
		if len(items) == 0 {
			writeJSON(w, 200, map[string]string{"document": doc})
			return
		}
		writeJSON(w, 200, items[0])
	case r.URL.Path == "/kosync/syncs/progress" && r.Method == http.MethodPut:
		var p koPosition
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
		if err != nil || json.Unmarshal(raw, &p) != nil || !p.valid() {
			writeJSON(w, 400, map[string]string{"message": "Invalid progress"})
			return
		}
		// 只保留定位信息，忽略客户端传来的额外书目元数据。
		p.Timestamp = s.now().Unix()
		body, err := json.Marshal(p)
		if err == nil {
			err = s.store.SaveKOProgress(ctx, id, p.Document, body, p.Timestamp)
		}
		if err != nil {
			s.internalError(w, r, "写入设备进度失败", err)
			return
		}
		writeJSON(w, 200, p)
	default:
		w.WriteHeader(404)
	}
}

func (s *Server) koPreview(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		methodNotAllowed(w, r, "GET")
		return
	}
	if state := requestAuthFromContext(r.Context()); state == nil || state.session == nil {
		w.WriteHeader(403)
		return
	}
	items, err := s.store.KOProgress(r.Context(), r.PathValue("id"), "")
	if err != nil {
		s.internalError(w, r, "预览设备进度失败", err)
		return
	}
	writeLibraryData(w, 200, map[string]any{"items": items})
}

func (s *Server) prepareKobo(w http.ResponseWriter, r *http.Request, bookID string, d *store.Device) bool {
	ctx := r.Context()
	offline, err := s.store.ContentPrivacy(ctx, "")
	hidden, e := s.store.HiddenFromDevice(ctx, bookID)
	if err != nil || e != nil || offline || hidden {
		s.writeAPIError(w, r, 403, "content_offline", "当前无法向设备发送此书", nil)
		return false
	}
	format, err := s.store.KoboFormat(ctx, bookID)
	if err != nil {
		s.internalError(w, r, "查询文件格式失败", err)
		return false
	}
	switch format {
	case "epub", "pdf", "cbz", "cbr", "txt":
	default:
		s.writeAPIError(w, r, 400, "invalid_request", "请使用 EPUB、PDF、CBZ、CBR 或 TXT 原件", nil)
		return false
	}
	d.BookID = bookID
	d.ExpiresAt = s.now().Add(15 * time.Minute).UTC().Format(time.RFC3339)
	return true
}

func (s *Server) kobo(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; form-action 'self'; frame-ancestors 'none'")
	switch r.Method {
	case http.MethodGet:
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = io.WriteString(w, `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>iRead 配送</title><h1>iRead</h1><form action="/kobo" method="post"><label>单书下载码 <input name="code" type="password" maxlength="16" autocomplete="off" required></label> <button>下载原件</button></form><p>15 分钟内有效，使用后失效。中断时请重新生成。</p></html>`)
	case http.MethodPost:
		ctx := r.Context()
		if offline, err := s.store.ContentPrivacy(ctx, ""); offline || err != nil {
			http.Error(w, "内容离线，请联系管理员", 403)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 1024)
		if err := r.ParseForm(); err != nil {
			http.Error(w, "下载请求无效", 400)
			return
		}
		code := strings.ToLower(strings.TrimSpace(r.PostForm.Get("code")))
		id, err := s.store.RedeemKobo(ctx, auth.HashToken(code), s.now().UTC().Format(time.RFC3339))
		if err != nil {
			s.internalError(w, r, "校验下载码失败", err)
			return
		}
		if hidden, err := s.store.HiddenFromDevice(ctx, id); id == "" || hidden || err != nil {
			http.Error(w, "下载码无效或已过期，请重新生成", 403)
			return
		}
		s.libraryHandlers.downloadBook(w, r, id)
	default:
		methodNotAllowed(w, r, "GET, POST")
	}
}
