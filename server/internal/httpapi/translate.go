package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	defaultTranslationURL       = "https://mtrans.soocoo.xyz/imme"
	maxTranslationResponseBytes = 64 << 10
)

var (
	errTranslatorBusy         = errors.New("翻译服务正在限流")
	errTranslationUnavailable = errors.New("翻译服务暂不可用")
)

type onlineTranslator struct {
	endpoint string
	client   http.Client
}

func newOnlineTranslator(endpoint, token string) *onlineTranslator {
	endpoint = strings.TrimSpace(endpoint)
	if endpoint == "" {
		endpoint, token = defaultTranslationURL, ""
	}
	target, err := url.Parse(endpoint)
	if err != nil || (target.Scheme != "https" && target.Scheme != "http") ||
		target.Hostname() == "" || target.User != nil || target.Fragment != "" {
		return nil
	}
	query, err := url.ParseQuery(target.RawQuery)
	if err != nil {
		return nil
	}
	if token = strings.TrimSpace(token); token != "" {
		query.Set("token", token)
		target.RawQuery = query.Encode()
	}
	return &onlineTranslator{
		endpoint: target.String(),
		client: http.Client{
			Timeout:   15 * time.Second,
			Transport: &http.Transport{},
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
}

func (h *ReaderDataHandlers) handleTranslate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeReaderError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		return
	}
	h.mutation(http.HandlerFunc(h.translateSelection)).ServeHTTP(w, r)
}

func (h *ReaderDataHandlers) translateSelection(w http.ResponseWriter, r *http.Request) {
	var input struct {
		BookID string `json:"bookId"`
		Text   string `json:"text"`
		To     string `json:"to"`
	}
	if !readToolJSON(w, r, &input) {
		return
	}
	text := strings.TrimSpace(input.Text)
	if text == "" || strings.ContainsRune(text, 0) || utf8.RuneCountInString(text) > 2000 ||
		(input.To != "en" && input.To != "zh-Hans") {
		writeReaderError(w, r, http.StatusBadRequest, "invalid_request", "请选择 2000 字以内的中文或英文正文", nil)
		return
	}
	if input.BookID != "" {
		if !validReaderID(input.BookID) {
			writeReaderError(w, r, 400, "invalid_request", "书籍标识无效", nil)
			return
		}
		if _, err := h.store.ContentPrivacy(r.Context(), input.BookID); err != nil {
			writeReaderError(w, r, 403, "content_offline", "无法确认联网权限", nil)
			return
		}
	}
	allowed, err := h.store.AuthorizeContentAccess(r.Context(), input.BookID, "translation")
	if err != nil || !allowed {
		writeReaderError(w, r, 403, "content_offline", "隐私设置不允许在线翻译", nil)
		return
	}
	result, err := h.translator.translate(r.Context(), text, input.To)
	if err != nil {
		if errors.Is(err, errTranslatorBusy) {
			writeReaderError(w, r, http.StatusTooManyRequests, "translation_busy", "翻译服务请求过多，请稍后重试", nil)
			return
		}
		if r.Context().Err() == nil {
			h.logger.Warn("在线翻译请求失败", "requestId", requestIDFromRequest(r))
		}
		writeReaderError(w, r, http.StatusServiceUnavailable, "translation_unavailable", "在线翻译暂不可用，请重试", nil)
		return
	}
	writeReaderData(w, http.StatusOK, map[string]string{"text": result})
}

func (t *onlineTranslator) translate(ctx context.Context, text, to string) (string, error) {
	if t == nil {
		return "", errTranslationUnavailable
	}
	from := "en"
	if to == "en" {
		from = "zh-Hans"
	}
	body, _ := json.Marshal(struct {
		Source string   `json:"source_lang"`
		Target string   `json:"target_lang"`
		Texts  []string `json:"text_list"`
	}{Source: from, Target: to, Texts: []string{text}})

	request, err := http.NewRequestWithContext(ctx, http.MethodPost, t.endpoint, bytes.NewReader(body))
	if err != nil {
		return "", errTranslationUnavailable
	}
	request.Header.Set("Content-Type", "application/json")
	response, err := t.client.Do(request)
	if err != nil {
		return "", errTranslationUnavailable
	}
	defer response.Body.Close()
	switch response.StatusCode {
	case http.StatusOK:
	case http.StatusTooManyRequests:
		return "", errTranslatorBusy
	default:
		return "", errTranslationUnavailable
	}
	encoded, err := io.ReadAll(io.LimitReader(response.Body, maxTranslationResponseBytes+1))
	if err != nil || len(encoded) > maxTranslationResponseBytes {
		return "", errTranslationUnavailable
	}
	var payload struct {
		Translations []struct {
			Text string `json:"text"`
		} `json:"translations"`
	}
	if err := json.Unmarshal(encoded, &payload); err != nil || len(payload.Translations) != 1 ||
		strings.TrimSpace(payload.Translations[0].Text) == "" {
		return "", errTranslationUnavailable
	}
	return payload.Translations[0].Text, nil
}
