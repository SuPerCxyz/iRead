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
	w.Header().Set("Content-Security-Policy", koboPolicy)
	switch r.Method {
	case http.MethodGet:
		writeKoboForm(w, 200, "")
	case http.MethodPost:
		ctx := r.Context()
		if offline, err := s.store.ContentPrivacy(ctx, ""); offline || err != nil {
			writeKoboForm(w, 403, "内容服务当前离线，请联系管理员后重试。")
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 1024)
		if err := r.ParseForm(); err != nil {
			writeKoboForm(w, 400, "下载请求无效，请重新输入。")
			return
		}
		code := strings.ToLower(strings.TrimSpace(r.PostForm.Get("code")))
		id, err := s.store.RedeemKobo(ctx, auth.HashToken(code), s.now().UTC().Format(time.RFC3339))
		if err != nil {
			s.logger.Error("校验下载码失败", "requestId", requestIDFromRequest(r))
			writeKoboForm(w, 500, "暂时无法校验下载码，请稍后重试。如已失效，请重新生成。")
			return
		}
		if hidden, err := s.store.HiddenFromDevice(ctx, id); id == "" || hidden || err != nil {
			writeKoboForm(w, 403, "下载码无效或已过期，请核对或重新生成。")
			return
		}
		original, apiErr := s.libraryHandlers.service.OpenOriginal(ctx, id)
		if apiErr != nil {
			writeKoboForm(w, apiErr.Status, "原件暂不可用，本次下载码已使用。请在原件恢复后重新生成。")
			return
		}
		serveOriginal(w, r, original)
	default:
		methodNotAllowed(w, r, "GET, POST")
	}
}
