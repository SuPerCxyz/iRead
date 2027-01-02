package httpapi

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/png"
	"io"
	"iread/server/internal/library"
	"iread/server/internal/publications"
	"iread/server/internal/reader/epub"
	"iread/server/internal/store"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestHub(t *testing.T) {
	e := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	s := &Server{store: e.store, now: e.clock.Now}
	e.mux.HandleFunc("/api/v1/hub", s.readingHub)
	a := *e.upload("test.pdf", []byte("sample one")).BookID
	b := *e.upload("copy.epub", []byte("sample two")).BookID
	post := func(body string, status int) {
		t.Helper()
		r := e.request("POST", "/api/v1/hub", []byte(body), "application/json")
		if r.Code != status {
			t.Fatalf("%d %s", r.Code, r.Body.String())
		}
	}
	get := func() store.Hub {
		r := e.request("GET", "/api/v1/hub?catalog=1", nil, "")
		if r.Code != 200 {
			t.Fatal(r.Body.String())
		}
		return decodeLibraryData[store.Hub](t, r)
	}
	post(`{"kind":"plan","minutes":1500}`, 400)
	post(`{"kind":"plan","minutes":25}`, 200)
	for _, id := range []string{a, b} {
		post(fmt.Sprintf(`{"kind":"edition","work":"作品","book":%q,"preferred":true}`, id), 200)
	}
	h := get()
	if len(h.Plans) != 1 || h.Plans[0].Minutes != 25 || len(h.Books) != 2 || h.Books[0].ID != b || h.Books[1].Preferred {
		t.Fatalf("%+v", h)
	}
	post(fmt.Sprintf(`{"kind":"edition","book":%q}`, a), 200)
	post(`{"kind":"plan","minutes":0}`, 200)
	if h := get(); len(h.Plans) > 0 || h.Books[0].Work != "" || h.Books[1].Work != "作品" {
		t.Fatalf("%+v", h)
	}
}
func TestHubPublications(t *testing.T) {
	e := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	s := &Server{store: e.store, now: e.clock.Now, fetchPublic: publications.Fetch, libraryHandlers: &LibraryHandlers{service: e.service}}
	e.mux.HandleFunc("/api/v1/publications", s.publicationAPI)
	post := func(body string, status int) {
		t.Helper()
		r := e.request("POST", "/api/v1/publications", []byte(body), "application/json")
		if r.Code != status {
			t.Fatalf("%d %s", r.Code, r.Body.String())
		}
	}
	post(`{"action":"save","source":{"kind":"article","url":"http://127.0.0.1/invalid"}}`, 400)
	post(`{"action":"save","source":{"kind":"article","url":"https://example.com/test","title":"文章"},"text":"这是测试内容"}`, 200)
	post(`{"action":"cache","parts":[1]}`, 200)
	post(`{"action":"read","parts":[1],"confirm":true}`, 200)
	r := e.request("GET", "/api/v1/publications?id=1", nil, "")
	list := decodeLibraryData[[]store.Publication](t, r)
	if len(list) != 1 || list[0].Unread != 0 || len(list[0].Parts) != 1 || list[0].Parts[0].Book == "" {
		t.Fatal(r.Body.String())
	}
	post(`{"action":"export","parts":[1]}`, 400)
	post(`{"action":"delete","source":{"id":1}}`, 200)
}
func TestHubAudio(t *testing.T) {
	env, _ := newRealIndexingTestEnv(t)
	var body strings.Builder
	mw := multipart.NewWriter(&body)
	file, _ := mw.CreateFormFile("track", "chapter.mp3")
	data := "ID3" + strings.Repeat("abc", 200000)
	io.WriteString(file, data)
	mw.Close()
	post := func(raw string) int {
		return env.request("POST", "/api/v1/audio?album=story", raw, mw.FormDataContentType()).Code
	}
	if post(body.String()[:80]) != 400 || post(body.String()) != 200 {
		t.Fatal("upload")
	}
	r := env.do("GET", "/api/v1/audio/1", "", "", func(r *http.Request) { r.Header.Set("Range", "bytes=524280-524300") })
	if r.Code != 206 || r.Body.String() != data[524280:524301] {
		t.Fatal(r.Code)
	}
	readingData[bool](t, env.request("POST", "/api/v1/audio", `{"action":"seek","track":{"id":1,"seconds":10}}`, "application/json"), 200)
	if env.do("GET", "/api/v1/audio/1", "", "", func(r *http.Request) { r.Header.Del("Cookie") }).Code != 401 {
		t.Error("unauthorized")
	}
	snapshot := filepath.Join(t.TempDir(), "db.sqlite")
	if err := env.store.Snapshot(t.Context(), snapshot); err != nil {
		t.Fatal(err)
	}
	db, err := store.Open(t.Context(), snapshot)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	tracks, err := db.Tracks(t.Context())
	if err != nil || len(tracks) != 1 || tracks[0].Seconds != 10 {
		t.Fatal(tracks, err)
	}
	audio, _, err := db.Audio(t.Context(), 1)
	if err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(audio)
	if err != nil || string(got) != data {
		t.Fatal("snapshot bytes", err)
	}
}
func TestHubAssistant(t *testing.T) {
	env, start := newRealIndexingTestEnv(t)
	start()
	var calls atomic.Int32
	var last atomic.Value
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		buf, _ := io.ReadAll(r.Body)
		last.Store(string(buf))
		io.WriteString(w, `{"choices":[{"message":{"content":"answer"}}]}`)
	}))
	defer provider.Close()
	env.server.assistant = AssistantConfig{Endpoint: provider.URL, Model: "test"}
	upload := env.uploadReaderFile(t, "readme.md", []byte("one\n明天会有新书"))
	id := *upload.BookID
	waitIndexReady(t, env, *upload.TaskID, id)
	public := env.uploadReaderFile(t, "public.md", []byte("另一本新书"))
	waitIndexReady(t, env, *public.TaskID, *public.BookID)
	readingData[any](t, env.request("POST", "/api/v1/search/index", "", ""), 202)
	end := time.Now().Add(5 * time.Second)
	for readingData[library.SearchStatus](t, env.request("GET", "/api/v1/search/index", "", ""), 200).Running {
		if time.Now().After(end) {
			t.Fatal("timeout")
		}
		time.Sleep(20 * time.Millisecond)
	}
	invoke := func(mode string, want int) {
		body := fmt.Sprintf(`{"mode":%q,"book":%q,"number":2,"keyword":"新书"}`, mode, id)
		r := env.request("POST", "/api/v1/assistant", body, "application/json")
		if r.Code != want {
			t.Fatal(r.Code, r.Body.String())
		}
	}
	invoke("ask", 200)
	invoke("review", 400)
	if err := env.store.SetContentPrivacy(t.Context(), id, true); err != nil {
		t.Fatal(err)
	}
	invoke("summary", 400)
	invoke("speech", 200)
	readingData[any](t, env.request("POST", "/api/v1/assistant", `{"mode":"ask","keyword":"新书"}`, "application/json"), 200)
	if !strings.Contains(last.Load().(string), "另一本新书") || strings.Contains(last.Load().(string), "明天会有") {
		t.Error("incorrect cross-book context")
	}
	if calls.Load() != 2 {
		t.Fatal("private request escaped")
	}
}
func TestHubReviewSkipsUnreadChapters(t *testing.T) {
	spine := make([]epub.SpineItem, 8)
	spine[0].Size = 6000
	c := store.ReadingCoverage{Total: 13, Ranges: []store.ReadingRange{{1, 6}, {13, 13}}}
	if got := coveredChapters(spine, 7, c); len(got) != 1 || got[0] != 1 {
		t.Fatal(got)
	}
	c.Ranges[0][1] = 5
	if len(coveredChapters(spine, 7, c)) != 0 {
		t.Fatal("partial chapter")
	}
}

func TestHubSubscriptionWorkflow(t *testing.T) {
	env, start := newRealIndexingTestEnv(t)
	start()
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewRGBA(image.Rect(0, 0, 30, 30))); err != nil {
		t.Fatal(err)
	}
	pages := map[string]string{
		"/repos/test/docs/git/trees/HEAD": `{"tree":[{"path":"README.md"},{"path":"a.png"}]}`,
		"/test/docs/HEAD/README.md":       "# 技术教程",
		"/search":                         `<main><a href="/story">新书</a></main>`,
		"/story":                          `<h1>新书</h1><main><a href="/one">第一章</a></main>`,
		"/one":                            `<article>测试正文</article>`,
		"/comic":                          `<h1>漫画</h1><main><a href="/page">第一话</a></main>`,
		"/page":                           `<article><img data-src="/file.png"/></article>`,
		"/file.png":                       picture.String(),
		"/manual":                         `<h1>文档</h1><nav><a href="/guide.md">安装</a></nav>`,
		"/guide.md":                       "# 安装\n第一版",
	}
	env.server.fetchPublic = func(ctx context.Context, raw string, _ int64) ([]byte, *url.URL, error) {
		u, err := url.Parse(raw)
		if err != nil {
			return nil, nil, err
		}
		if pages[u.Path] == "" {
			return nil, nil, publications.ErrSource
		}
		return []byte(pages[u.Path]), u, nil
	}
	const endpoint = "/api/v1/publications"
	post := func(body string) *httptest.ResponseRecorder {
		return env.request("POST", endpoint, body, "application/json")
	}
	load := func(id int64) store.Publication {
		return readingData[[]store.Publication](t, env.request("GET", fmt.Sprintf("%s?id=%d", endpoint, id), "", ""), 200)[0]
	}
	readingData[int64](t, post(`{"action":"save","source":{"kind":"source","title":"测试","url":"https://example.org/search?q={q}"}}`), 200)
	hits := readingData[[]store.Part](t, post(`{"action":"search","text":"新书"}`), 200)
	if len(hits) != 1 || hits[0].URL != "https://example.org/story" {
		t.Fatal(hits)
	}
	repo := readingData[int64](t, post(`{"action":"save","source":{"kind":"docs","url":"https://github.com/test/docs"}}`), 200)
	if item := load(repo); item.Total != 1 || item.Parts[0].Title != "README.md" {
		t.Fatal(item)
	}
	for _, kind := range []string{"novel", "comic", "docs"} {
		slug := map[string]string{"novel": "story", "docs": "manual", "comic": "comic"}[kind]
		id := readingData[int64](t, post(fmt.Sprintf(`{"action":"save","source":{"kind":%q,"url":"https://example.org/%s"}}`, kind, slug)), 200)
		item := load(id)
		cache := func() string {
			return readingData[string](t, post(fmt.Sprintf(`{"action":"cache","parts":[%d]}`, item.FirstID)), 200)
		}
		book := cache()
		if book == "" || load(id).Parts[0].Book != book {
			t.Fatal(item)
		}
		switch kind {
		case "novel":
			pages["/story"] += `<a href="/two">第二章</a>`
			pages["/story"] = strings.Replace(pages["/story"], "</main>", "", 1) + "</main>"
			item.Parts = nil
			if _, err := env.server.refreshPublication(t.Context(), item); err != nil {
				t.Fatal(err)
			}
			if load(id).Total != 2 {
				t.Fatal("update failed")
			}
			delete(pages, "/story")
			if _, e := env.server.refreshPublication(t.Context(), load(id)); e == nil || load(id).Total != 2 || load(id).Parts[0].Book != book {
				t.Error("source failure destroyed cached chapters")
			}
		case "comic":
			file, err := env.store.BookFileByBookID(t.Context(), book)
			if err != nil || file.Extension != "cbz" {
				t.Fatal(file, err)
			}
		case "docs":
			pages["/guide.md"] = "# 安装\n新版"
			updated := cache()
			history := load(id).Parts[0].History
			if updated == book || len(history) != 1 || history[0] != book {
				t.Fatal(updated, history)
			}
		}
	}
}
