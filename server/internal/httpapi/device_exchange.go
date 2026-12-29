package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"iread/server/internal/auth"
	"iread/server/internal/store"
)

type koComparison struct {
	Token      string `json:"token"`
	LocalPage  int    `json:"localPage"`
	RemotePage int    `json:"remotePage"`
	PageCount  int    `json:"pageCount"`
	CanPull    bool   `json:"canPull"`
	CanPush    bool   `json:"canPush"`
	Reason     string `json:"reason"`
	guard      store.DeviceExchange
	source     koPosition
	format     string
	restart    int64
}

func (s *Server) compareKO(ctx context.Context, id, doc, book string) (koComparison, error) {
	var c koComparison
	rows, err := s.store.KOProgress(ctx, id, doc)
	if err != nil {
		return c, err
	}
	if len(rows) != 1 || json.Unmarshal(rows[0], &c.source) != nil {
		return c, store.ErrBookNotFound
	}
	detail, err := s.store.GetBookDetail(ctx, book)
	if err != nil {
		return c, err
	}
	c.format = detail.Format
	local, err := s.store.GetReadingProgress(ctx, book)
	if err != nil {
		return c, err
	}
	c.guard = store.DeviceExchange{Owner: id, Document: doc, Body: string(rows[0]), BookID: book, FileVersion: detail.File.SHA256, IndexVersion: detail.IndexVersion}
	c.guard.ResetRevision, err = s.store.ResetRevision(ctx, book)
	if err != nil {
		return c, err
	}
	if local != nil {
		c.guard.Revision = local.Revision
		c.restart = local.RestartRevision
		var p struct {
			Page int `json:"page"`
		}
		if local.FileVersion == detail.File.SHA256 && json.Unmarshal(local.LocatorPayload, &p) == nil {
			c.LocalPage = p.Page
		}
	}
	raw, _ := json.Marshal(c.guard)
	c.Token = auth.HashToken(string(raw))
	if c.format != "pdf" && c.format != "cbz" && c.format != "cbr" {
		c.Reason = "当前格式无法与 KOReader 的原始定位精确互换"
		return c, nil
	}
	if detail.Metadata.PageCount != nil {
		c.PageCount = int(*detail.Metadata.PageCount)
	}
	switch value := c.source.Progress.(type) {
	case float64:
		if value == float64(int(value)) {
			c.RemotePage = int(value)
		}
	case string:
		c.RemotePage, _ = strconv.Atoi(value)
	}
	if c.RemotePage < 1 || c.RemotePage > c.PageCount {
		c.Reason = "设备页码无法与本书总页数对应，请检查原件及版本"
		return c, nil
	}
	c.CanPull = true
	c.CanPush = c.LocalPage >= 1 && c.LocalPage <= c.PageCount
	if !c.CanPush {
		c.Reason = "本书暂无可发送的有效页码"
	}
	return c, nil
}

func (s *Server) exchangeKO(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		methodNotAllowed(w, r, "POST")
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	if state := requestAuthFromContext(r.Context()); state == nil || state.session == nil {
		w.WriteHeader(403)
		return
	}
	var input struct {
		BookID   string `json:"bookId"`
		Document string `json:"document"`
		Action   string `json:"action"`
		Token    string `json:"token"`
	}
	if !readToolJSON(w, r, &input) {
		return
	}
	ctx, id := r.Context(), r.PathValue("id")
	if !validReaderID(input.BookID) || !validReaderID(input.Document) || !validReaderID(id) {
		s.writeAPIError(w, r, 400, "invalid_request", "设备或图书标识无效", nil)
		return
	}
	if offline, err := s.store.ContentPrivacy(ctx, ""); err != nil || offline {
		s.writeAPIError(w, r, 403, "content_offline", "全局隐私设置阻止设备同步", nil)
		return
	}
	if offline, err := s.store.ContentPrivacy(ctx, input.BookID); err != nil || offline {
		s.writeAPIError(w, r, 403, "content_offline", "隐私设置阻止设备同步", nil)
		return
	}
	if hidden, err := s.store.HiddenFromDevice(ctx, input.BookID); err != nil || hidden {
		s.writeAPIError(w, r, 404, "not_found", "找不到可同步图书", nil)
		return
	}
	c, err := s.compareKO(ctx, id, input.Document, input.BookID)
	if err != nil {
		s.writeAPIError(w, r, 404, "not_found", "设备进度或书籍已失效", nil)
		return
	}
	if input.Action == "preview" {
		writeLibraryData(w, 200, c)
		return
	}
	conflict := func() { s.writeAPIError(w, r, 409, "revision_conflict", "进度有变化，请重新比较", nil) }
	if input.Token != c.Token {
		conflict()
		return
	}
	switch {
	case input.Action == "pull" && c.CanPull:
		page := c.RemotePage
		locator := map[string]any{"locatorVersion": 1, "page": page, "pageOffset": 0}
		kind := "pdf-page"
		percent := float64(page-1) / float64(max(1, c.PageCount-1)) * 100
		if c.format != "pdf" {
			kind = "comic-page"
			if c.PageCount == 1 {
				percent = 100
			}
			locator["mode"] = "single"
			locator["direction"] = "ltr"
			locator["fit"] = "screen"
		}
		payload, _ := json.Marshal(locator)
		_, _, err = s.store.PutReadingProgress(ctx, store.PutReadingProgressParams{
			DeviceExchange: &c.guard, BookID: c.guard.BookID, FileVersion: c.guard.FileVersion,
			Format: c.format, LocatorType: kind, LocatorPayload: payload,
			BaseRevision: c.guard.Revision, RestartRevision: c.restart,
			ClientMutationID: "ko-" + c.Token, ProgressPercent: percent,
		})
	case input.Action == "push" && c.CanPush:
		percent := float64(c.LocalPage) / float64(c.PageCount)
		remote := koPosition{Document: input.Document, Device: "iRead", DeviceID: "iread-" + id, Progress: c.LocalPage, Percentage: &percent, Timestamp: s.now().Unix()}
		body, _ := json.Marshal(remote)
		err = s.store.PushKOProgress(ctx, c.guard, body, remote.Timestamp)
	default:
		s.writeAPIError(w, r, 422, "invalid_request", "无法映射该方向的阅读位置", nil)
		return
	}
	if err != nil {
		var rev *store.ProgressRevisionConflictError
		if errors.Is(err, store.ErrDeviceProgress) || errors.As(err, &rev) {
			conflict()
			return
		}
		s.internalError(w, r, "同步设备进度失败", err)
		return
	}
	updated, err := s.compareKO(ctx, id, input.Document, input.BookID)
	if err != nil {
		conflict()
		return
	}
	writeLibraryData(w, 200, updated)
}
