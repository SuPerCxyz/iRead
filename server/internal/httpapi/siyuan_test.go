package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestSiyuanConsent(t *testing.T) {
	env, start := newRealIndexingTestEnv(t)
	start()
	book := env.uploadReaderFile(t, "书.txt", []byte("book body"))
	waitIndexReady(t, env, *book.TaskID, *book.BookID)
	var count atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := count.Add(1)
		var data struct{ Notebook, Path, Markdown string }
		if json.NewDecoder(r.Body).Decode(&data) != nil || data.Path != "/a／b" || data.Markdown != "测试" || data.Notebook != "demo" || r.Header.Get("Authorization") != "Token private" || r.URL.Path != "/api/filetree/createDocWithMd" {
			t.Error("unexpected upstream request")
		}
		if n == 2 {
			http.Redirect(w, r, "/redirect", 307)
			return
		}
		_, _ = w.Write([]byte(`{"code":0,"data":"created"}`))
	}))
	defer upstream.Close()
	env.server.siyuan = siyuanConfig{upstream.URL, "private", "demo"}
	const path = "/api/v1/notes/siyuan"
	call := func(method, body string, code int) string {
		t.Helper()
		res := env.request(method, path, body, "application/json")
		if res.Code != code || strings.Contains(res.Body.String(), "private") {
			t.Fatalf("%d %s", res.Code, res.Body)
		}
		return res.Body.String()
	}
	input := `{"title":"a/b","markdown":"测试","bookIds":["` + *book.BookID + `"]}`
	call("POST", input, 403)
	call("PUT", `{"enabled":true}`, 200)
	if !strings.Contains(call("POST", input, 200), "created") {
		t.Fatal("missing upstream id")
	}
	call("POST", input, 502)
	if err := env.store.SetContentPrivacy(t.Context(), *book.BookID, true); err != nil {
		t.Fatal(err)
	}
	call("POST", input, 403)
	if err := env.store.SetContentPrivacy(t.Context(), *book.BookID, false); err != nil {
		t.Fatal(err)
	}
	call("PUT", `{"enabled":false}`, 200)
	call("POST", input, 403)
	if count.Load() != 2 {
		t.Fatal("unexpected requests")
	}
}
