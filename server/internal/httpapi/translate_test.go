package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestOnlineTranslationRoute(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Method != http.MethodPost || r.URL.Path != "/imme" || r.Header.Get("Content-Type") != "application/json" ||
			r.URL.Query().Get("token") != "test + token" || r.URL.Query().Get("tenant") != "fixture" ||
			r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Error("上游路由、认证或请求头不符合配置")
		}
		var received struct {
			Source string   `json:"source_lang"`
			Target string   `json:"target_lang"`
			Texts  []string `json:"text_list"`
		}
		decoder := json.NewDecoder(r.Body)
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&received); err != nil || len(received.Texts) != 1 {
			t.Errorf("上游选区请求结构无效: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}

		quote := received.Texts[0]
		switch quote {
		case "The reader opens the book.":
			if received.Source != "en" || received.Target != "zh-Hans" {
				t.Error("英译中翻译方向不正确")
			}
			fmt.Fprint(w, `{"translations":[{"text":"读者打开书。"}]}`)
		case "读者打开书。":
			if received.Source != "zh-Hans" || received.Target != "en" {
				t.Error("中译英翻译方向不正确")
			}
			fmt.Fprint(w, `{"translations":[{"text":"The reader opens the book."}]}`)
		case "rate":
			w.WriteHeader(http.StatusTooManyRequests)
		case "redirect":
			http.Redirect(w, r, "/elsewhere", http.StatusTemporaryRedirect)
		case "oversized":
			fmt.Fprintf(w, `{"translations":[{"text":%q}]}`, strings.Repeat("x", maxTranslationResponseBytes))
		case "invalid":
			fmt.Fprint(w, `{"translations":[{"text":""}]}`)
		default:
			if len([]rune(quote)) != 2000 {
				t.Errorf("预期转发 2000 字的边界选段，得到 %d 字", len([]rune(quote)))
			}
			fmt.Fprint(w, `{"translations":[{"text":"Boundary"}]}`)
		}
	}))
	defer upstream.Close()

	env := newReaderAPIEnv(t)
	var logs strings.Builder
	handlers, err := NewReaderDataHandlers(ReaderDataOptions{
		Store: env.store, RequireAuth: readerTestAuth, RequireCSRF: readerTestCSRF,
		Logger:         slog.New(slog.NewTextHandler(&logs, nil)),
		TranslationURL: upstream.URL + "/imme?tenant=fixture", TranslationToken: "test + token",
	})
	if err != nil {
		t.Fatal(err)
	}
	env.mux = http.NewServeMux()
	handlers.RegisterReaderDataRoutes(env.mux)

	for _, tc := range []struct {
		name, quote, target, result string
		status                      int
		auth, csrf                  bool
	}{
		{name: "未认证", quote: "The reader opens the book.", target: "zh-Hans", status: 401},
		{name: "缺少 CSRF", quote: "The reader opens the book.", target: "zh-Hans", auth: true, status: 403},
		{name: "空选区", quote: " ", target: "en", auth: true, csrf: true, status: 400},
		{name: "非法目标", quote: "reading", target: "fr", auth: true, csrf: true, status: 400},
		{name: "超长选区", quote: strings.Repeat("字", 2001), target: "en", auth: true, csrf: true, status: 400},
		{name: "英译中", quote: " The reader opens the book. ", target: "zh-Hans", auth: true, csrf: true, status: 200, result: "读者打开书。"},
		{name: "中译英", quote: "读者打开书。", target: "en", auth: true, csrf: true, status: 200, result: "The reader opens the book."},
		{name: "输入边界", quote: strings.Repeat("字", 2000), target: "en", auth: true, csrf: true, status: 200, result: "Boundary"},
		{name: "上游限流", quote: "rate", target: "en", auth: true, csrf: true, status: 429, result: "translation_busy"},
		{name: "上游重定向", quote: "redirect", target: "en", auth: true, csrf: true, status: 503, result: "translation_unavailable"},
		{name: "上游响应超限", quote: "oversized", target: "en", auth: true, csrf: true, status: 503, result: "translation_unavailable"},
		{name: "空译文", quote: "invalid", target: "en", auth: true, csrf: true, status: 503, result: "translation_unavailable"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			before := calls.Load()
			body, _ := json.Marshal(map[string]string{"text": tc.quote, "to": tc.target})
			resp := env.request(http.MethodPost, "/api/v1/translate", string(body), tc.auth, tc.csrf, nil)
			if resp.Code != tc.status || !strings.Contains(resp.Body.String(), tc.result) {
				t.Fatalf("status = %d, body = %s, want %d and %q", resp.Code, resp.Body.String(), tc.status, tc.result)
			}
			if (tc.status == http.StatusBadRequest || tc.status == http.StatusUnauthorized || tc.status == http.StatusForbidden) && calls.Load() != before {
				t.Error("未通过请求校验时仍转发了选段")
			}
			if tc.quote == "redirect" && calls.Load() != before+1 {
				t.Error("上游重定向带着原请求继续发送")
			}
		})
	}
	book, _ := env.insertBook("pdf")
	if err := env.store.SetContentPrivacy(t.Context(), book, true); err != nil {
		t.Fatal(err)
	}
	before := calls.Load()
	for _, id := range []string{"", book} {
		body, _ := json.Marshal(map[string]string{"text": "The reader opens the book.", "to": "zh-Hans", "bookId": id})
		res := env.request(http.MethodPost, "/api/v1/translate", string(body), true, true, nil)
		if res.Code != 403 || calls.Load() != before {
			t.Fatal("private translation forwarded")
		}
	}
	if strings.Contains(logs.String(), "test + token") || strings.Contains(logs.String(), "test+%2B+token") ||
		strings.Contains(logs.String(), "The reader opens the book.") {
		t.Error("服务日志含上游令牌或选段")
	}
}

func TestOnlineTranslationDefaultAndCancellation(t *testing.T) {
	if got := newOnlineTranslator("", "unused"); got.endpoint != defaultTranslationURL {
		t.Error("默认外部地址错误或附加了自定义令牌")
	}
	if newOnlineTranslator("file:///tmp/imme", "") != nil || newOnlineTranslator("http://user:pass@localhost/imme", "") != nil {
		t.Error("不支持的服务地址进入了翻译客户端")
	}

	started := make(chan struct{})
	disconnected := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		close(started)
		select {
		case <-r.Context().Done():
			close(disconnected)
		case <-time.After(3 * time.Second):
		}
	}))
	defer upstream.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	result := make(chan error, 1)
	go func() {
		_, err := newOnlineTranslator(upstream.URL+"/imme", "").translate(ctx, "test excerpt", "en")
		result <- err
	}()
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("测试上游未收到请求")
	}
	cancel()
	select {
	case <-disconnected:
	case <-time.After(3 * time.Second):
		t.Fatal("客户端取消没有传到上游")
	}
	if err := <-result; !errors.Is(err, errTranslationUnavailable) {
		t.Errorf("取消错误 = %v", err)
	}
}
