package httpapi

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"strings"
	"sync/atomic"
	"testing"

	"iread/server/internal/store"
)

const novelPath = "/api/v1/novels"
const novelFixture = "https://ixdzs8.com/read/555117/"

type novelTransport func(*http.Request) (*http.Response, error)

func (fn novelTransport) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }

func novelResponse(status int, text string) *http.Response {
	h := http.Header{"Content-Type": {"text/html; charset=utf-8"}}
	if status == 302 {
		h.Set("Location", "https://127.0.0.1/private")
	}
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(text)), Header: h}
}

func novelCall[T any](t *testing.T, e *testEnv, method, path string, body any, status int) T {
	t.Helper()
	var str string
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		str = string(b)
	}
	rec := e.request(method, novelPath+path, str, "application/json")
	if rec.Code != status {
		t.Fatalf("%s %s got %d want %d %.450s", method, path, rec.Code, status, rec.Body.String())
	}
	var res struct {
		Data  T
		Error struct {
			Code    string
			Details map[string]any
		}
	}
	if json.Unmarshal(rec.Body.Bytes(), &res) != nil {
		t.Fatal("bad response")
	}
	if status == 409 && strings.HasSuffix(res.Error.Code, "_conflict") && res.Error.Details["current"] == nil {
		t.Fatal("missing current")
	}
	return res.Data
}

func manualFixture(url string) map[string]any {
	return map[string]any{"url": url, "manual": map[string]any{"url": url, "title": "潮汐来信", "schemaVersion": 1, "chapters": []any{
		map[string]any{"title": "离岸", "url": url + "p1.html", "text": "岸上的雨停了。"},
		map[string]any{"title": "南风", "url": url + "p2.html"},
	}}}
}

func novelChapters(t *testing.T, e *testEnv, path, source string) []store.NovelEntry {
	t.Helper()
	return novelCall[struct{ Items []store.NovelEntry }](t, e, "GET", path+"/sources/"+source+"/chapters", nil, 200).Items
}

func TestNovelManualAndCAS(t *testing.T) {
	e := newTestEnv(t)
	novelCall[any](t, e, "GET", "", nil, 401)
	e.setupAdmin(t, testAdminPassword)
	if e.do("POST", novelPath, `{}`, "application/json", func(r *http.Request) { r.Header.Del(csrfHeaderName) }).Code != 403 {
		t.Fatal("csrf")
	}
	e.server.novelNet.client = &http.Client{Transport: novelTransport(func(*http.Request) (*http.Response, error) {
		t.Fatal("manual mode must not contact a website")
		return nil, nil
	})}
	a := manualFixture(novelFixture)
	cat := novelCall[store.NovelCatalog](t, e, "POST", "/preview", a, 200)
	if len(cat.Chapters) != 2 || cat.Chapters[0].Text != "" {
		t.Fatal("preview")
	}
	n := novelCall[store.Novel](t, e, "POST", "", a, 200)
	path := "/" + n.ID
	novelCall[any](t, e, "POST", "", a, 409)
	rows := novelChapters(t, e, path, n.SourceID)
	if len(rows) != 2 || !rows[0].Cached || rows[1].Cached {
		t.Fatal(rows)
	}
	chapter := path + "/chapters/" + rows[1].ID
	novelCall[any](t, e, "GET", chapter, nil, 404)
	novelCall[any](t, e, "POST", chapter, map[string]any{}, 422)
	novelCall[any](t, e, "POST", chapter, map[string]any{"text": "乱码\ue000"}, 422)
	novelCall[store.NovelEntry](t, e, "POST", chapter, map[string]any{"text": "南风吹来了。"}, 200)
	novelCall[any](t, e, "DELETE", path+"/cache", nil, 200)
	if novelCall[store.NovelEntry](t, e, "GET", chapter, nil, 200).Text != "南风吹来了。" {
		t.Fatal("manual text lost")
	}
	progress := map[string]any{"baseRevision": 0, "chapterId": rows[0].ID, "sourceId": n.SourceID, "offset": .4, "anchor": "雨停"}
	novelCall[store.NovelProgress](t, e, "PUT", path+"/progress", progress, 200)
	b := manualFixture("https://ixdzs8.com/read/9999/")
	b["novelId"] = n.ID
	n = novelCall[store.Novel](t, e, "POST", "", b, 200)
	if len(n.Sources) != 2 || n.SourceID != n.Sources[0].ID || n.Progress.Offset != .4 {
		t.Fatal("add switched source")
	}
	other := n.Sources[1].ID
	progress["sourceId"] = other
	progress["baseRevision"] = 1
	novelCall[any](t, e, "PUT", path+"/progress", progress, 404)
	progress["chapterId"] = novelChapters(t, e, path, other)[1].ID
	novelCall[any](t, e, "PUT", path+"/progress", progress, 404)
	if novelCall[store.Novel](t, e, "GET", path, nil, 200).Progress != n.Progress {
		t.Fatal("invalid jump changed progress")
	}
	progress["chapterId"] = novelChapters(t, e, path, other)[0].ID
	statuses := make(chan int, 2)
	for i := 1; i <= 2; i++ {
		progress["offset"] = float64(i) / 10
		body, _ := json.Marshal(progress)
		go func() {
			statuses <- e.request("PUT", novelPath+path+"/progress", string(body), "application/json").Code
		}()
	}
	if x, y := <-statuses, <-statuses; x+y != 609 || x != 200 && x != 409 {
		t.Fatalf("concurrent statuses %d %d", x, y)
	}
	progress["offset"] = .9
	novelCall[any](t, e, "PUT", path+"/progress", progress, 409)
	novelCall[any](t, e, "DELETE", path+"/sources/"+other, nil, 409)
	novelCall[any](t, e, "DELETE", path+"/sources/"+n.SourceID, nil, 200)
	for _, invalid := range []map[string]any{{"autoUpdate": 1}, {"conversion": "bad"}, {"reflow": map[string]any{"fontSize": 501}}, {"replacements": 42}, {"replacements": "=>空"}} {
		novelCall[any](t, e, "PUT", path+"/preferences", map[string]any{"baseRevision": 0, "value": invalid}, 400)
	}
	prefs := map[string]any{"baseRevision": 0, "value": map[string]any{"conversion": "cn", "autoUpdate": true, "reflow": map[string]any{"fontSize": 18, "theme": "paper"}, "replacements": "潮汐=>潮水"}}
	novelCall[store.NovelPreferences](t, e, "PUT", path+"/preferences", prefs, 200)
	novelCall[any](t, e, "PUT", path+"/preferences", prefs, 409)
	mark := map[string]any{"baseRevision": 0, "chapterId": progress["chapterId"], "kind": "note", "offset": .35, "note": "回顾", "color": "pink"}
	item := novelCall[store.NovelMark](t, e, "PUT", path+"/annotations", mark, 200)
	mark["id"] = item.ID
	novelCall[any](t, e, "PUT", path+"/annotations", mark, 409)
	mark["baseRevision"] = 1
	novelCall[any](t, e, "PUT", path+"/annotations", mark, 200)
	novelCall[any](t, e, "DELETE", path+"/annotations/"+item.ID+"?baseRevision=1", nil, 409)
	novelCall[any](t, e, "DELETE", path+"/annotations/"+item.ID+"?baseRevision=2", nil, 200)
	e.reopen()
	saved := novelCall[store.Novel](t, e, "GET", path, nil, 200)
	if saved.SourceID != other || saved.Progress.Revision != 2 {
		t.Fatal("lost state")
	}
	novelCall[any](t, e, "DELETE", path, nil, 200)
	novelCall[any](t, e, "GET", path, nil, 404)
}

func TestNovelRemoteLifecycle(t *testing.T) {
	e := newAuthenticatedTestEnv(t)
	var calls atomic.Int32
	status := 200
	added := ""
	// 只替换传输层，保留实际 URL 校验、重定向策略和 API 认证。
	client, err := e.server.novelNet.acquire("ixdzs8")
	if err != nil {
		t.Fatal(err)
	}
	e.server.novelNet.release()
	client.Transport = novelTransport(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		if r.Header.Get("Cookie")+r.Header.Get("Authorization")+r.Header.Get("Referer") != "" || r.URL.Host != "ixdzs8.com" {
			t.Fatal("leaked credentials")
		}
		text := `<h1>潮汐来信</h1><ul class="chapter"><li><a href="p1.html">离岸</a></li><li><a href="p2.html">南风</a></li>` + added + `</ul>`
		if strings.HasSuffix(r.URL.Path, ".html") {
			text = `<h1>离岸</h1><div id="content"><p>岸上的雨停了，海边的风还在吹。她等了一个上午，轮船终于鸣笛。</p><script>bad</script></div>`
		}
		return novelResponse(status, text), nil
	})
	body := map[string]any{"url": novelFixture + "p2.html"}
	if err := e.store.SetContentPrivacy(t.Context(), "", true); err != nil {
		t.Fatal(err)
	}
	novelCall[any](t, e, "POST", "/preview", body, 403)
	if calls.Load() != 0 {
		t.Fatal("outbound while offline")
	}
	if err := e.store.SetContentPrivacy(t.Context(), "", false); err != nil {
		t.Fatal(err)
	}
	cat := novelCall[store.NovelCatalog](t, e, "POST", "/preview", body, 200)
	if cat.ChapterURL != body["url"] || len(cat.Chapters) != 2 {
		t.Fatal(cat)
	}
	n := novelCall[store.Novel](t, e, "POST", "", body, 200)
	path := "/" + n.ID
	rows := novelChapters(t, e, path, n.SourceID)
	chapter := path + "/chapters/" + rows[0].ID
	novelCall[any](t, e, "GET", chapter, nil, 404)
	if calls.Load() != 2 {
		t.Fatal("eager fetch")
	}
	content := novelCall[store.NovelEntry](t, e, "POST", chapter, map[string]any{}, 200)
	if !strings.Contains(content.Text, "鸣笛") || strings.Contains(content.Text, "bad") {
		t.Fatal("wrong extraction")
	}
	novelCall[any](t, e, "POST", chapter, map[string]any{}, 200)
	if calls.Load() != 3 {
		t.Fatal("cache miss")
	}
	status = 302
	refresh := map[string]any{"sourceId": n.SourceID}
	novelCall[any](t, e, "POST", path+"/refresh", refresh, 502)
	if calls.Load() != 4 || len(novelChapters(t, e, path, n.SourceID)) != 2 {
		t.Fatal("redirect or data loss")
	}
	status = 200
	added = `<li><a href="p3.html">灯塔</a></li>`
	n = novelCall[store.Novel](t, e, "POST", path+"/refresh", refresh, 200)
	if n.Sources[0].Count != 3 || novelChapters(t, e, path, n.SourceID)[0].ID != rows[0].ID {
		t.Fatal("refresh changed IDs")
	}
	novelCall[any](t, e, "DELETE", path+"/cache", nil, 200)
	novelCall[any](t, e, "GET", chapter, nil, 404)
	novelCall[any](t, e, "PUT", "/sites/ixdzs8", map[string]any{"enabled": false}, 200)
	novelCall[any](t, e, "POST", chapter, map[string]any{}, 403)
	if calls.Load() != 5 {
		t.Fatal("disabled network access")
	}
	db, err := sql.Open("sqlite", readerTestDSN(e.dbPath))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec(`CREATE TRIGGER reject_second BEFORE INSERT ON novel_chapters WHEN new.ordinal=1 BEGIN SELECT RAISE(ABORT,'test'); END`); err != nil {
		t.Fatal(err)
	}
	novelCall[any](t, e, "POST", "", manualFixture("https://ixdzs8.com/read/777/"), 500)
	var count int
	if err = db.QueryRow("SELECT COUNT(*) FROM novels").Scan(&count); err != nil || count != 1 {
		t.Fatal("partial import")
	}
}

func TestNovelBoundaries(t *testing.T) {
	for _, raw := range []string{"127.0.0.1", "::1", "10.0.0.1", "::ffff:172.16.1.1", "192.168.1.1", "100.64.0.8", "169.254.169.254", "fc00::1", "64:ff9b::1", "2001:db8::2", "224.0.0.4", "198.18.0.1"} {
		if publicNovelIP(netip.MustParseAddr(raw)) {
			t.Errorf("allowed %s", raw)
		}
	}
	e := newAuthenticatedTestEnv(t)
	e.server.novelNet.client = &http.Client{Transport: novelTransport(func(*http.Request) (*http.Response, error) { t.Fatal("unexpected request"); return nil, nil })}
	for _, raw := range []string{"http://ixdzs8.com/read/1/", "https://localhost/read/1/", "https://127.0.0.1/read/1/", "https://ixdzs8.com:8080/read/1/", novelFixture + "?secret=1", "https://u:p@ixdzs8.com/read/1/", "https://ixdzs8.com.fake/read/1/"} {
		novelCall[any](t, e, "POST", "/preview", map[string]any{"url": raw}, 422)
	}
	novelCall[any](t, e, "POST", "/preview", map[string]any{"url": "https://ixdzs8.com/"}, 400)
	for i := 0; i < 40; i++ {
		if _, err := e.server.novelNet.acquire("ixdzs8"); err != nil {
			t.Fatal(err)
		}
		e.server.novelNet.release()
	}
	if _, err := e.server.novelNet.acquire("ixdzs8"); err != errNovelBusy {
		t.Fatal(fmt.Sprint(err))
	}
}

func TestNovelSupplementSurvivesRefresh(t *testing.T) {
	e := newAuthenticatedTestEnv(t)
	catalog := `<h1>岛</h1><ul class="chapter"><li><a href="p3.html">清晨</a></li></ul>`
	e.server.novelNet.client = &http.Client{Transport: novelTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() != novelFixture {
			t.Fatal("manual chapter request")
		}
		return novelResponse(200, catalog), nil
	})}
	n := novelCall[store.Novel](t, e, "POST", "", map[string]any{"url": novelFixture}, 200)
	path := "/" + n.ID
	patch := manualFixture(novelFixture)
	extra := patch["manual"].(map[string]any)["chapters"].([]any)
	extra[0].(map[string]any)["url"] = novelFixture + "p4.html"
	extra[1].(map[string]any)["url"] = novelFixture + "p5.html"
	patch["novelId"] = n.ID
	novelCall[store.Novel](t, e, "POST", "", patch, 200)
	chapters := novelChapters(t, e, path, n.SourceID)
	if len(chapters) != 3 || !chapters[1].Cached {
		t.Fatal(chapters)
	}
	novelCall[any](t, e, "POST", path+"/chapters/"+chapters[2].ID, map[string]any{}, 422)
	novelCall[store.NovelMark](t, e, "PUT", path+"/annotations", map[string]any{"baseRevision": 0, "chapterId": chapters[0].ID, "kind": "bookmark", "offset": .1, "color": "yellow"}, 200)
	catalog = `<h1>岛</h1><ul class="chapter"><li><a href="p1.html">晴朗</a></li><li><a href="p2.html">海洋</a></li></ul>`
	novelCall[store.Novel](t, e, "POST", path+"/refresh", map[string]any{"sourceId": n.SourceID}, 200)
	novelCall[any](t, e, "DELETE", path+"/cache", nil, 200)
	current := novelChapters(t, e, path, n.SourceID)
	if len(current) != 5 || current[2].ID != chapters[0].ID || current[3].ID != chapters[1].ID || current[4].ID != chapters[2].ID {
		t.Fatal(current)
	}
	if novelCall[store.NovelEntry](t, e, "GET", path+"/chapters/"+chapters[1].ID, nil, 200).Text != "岸上的雨停了。" {
		t.Fatal("manual text lost")
	}
	marks := novelCall[struct{ Items []store.NovelMark }](t, e, "GET", path+"/annotations", nil, 200)
	if len(marks.Items) != 1 || marks.Items[0].ChapterID != chapters[0].ID {
		t.Fatal(marks)
	}
}

// 模拟七站页面，串联目录预览、入库、章节懒加载及跨来源进度提交。任何请求均不出测试进程。
func TestNovelSevenSourceReading(t *testing.T) {
	e := newAuthenticatedTestEnv(t)
	var id string
	for i, fixture := range []struct{ book, directory, chapter, node string }{
		{"https://ixdzs8.com/read/123/", "", "https://ixdzs8.com/read/123/p1.html", "page-content"},
		{"https://www.69shuba.com/book/123.htm", "https://www.69shuba.com/book/123/", "https://www.69shuba.com/txt/123/1", "txtnav"},
		{"https://www.piaotia.com/bookinfo/0/123.html", "https://www.piaotia.com/html/0/123/", "https://www.piaotia.com/html/0/123/1.html", "content"},
		{"https://www.qidian.com/book/123/", "", "https://www.qidian.com/chapter/123/1/", "read-content"},
		{"https://fanqienovel.com/page/123", "", "https://fanqienovel.com/reader/456", "muye-reader-content"},
		{"https://www.qimao.com/shuku/123/", "", "https://www.qimao.com/shuku/123-1/", "chapter-detail-article"},
		{"https://www.zongheng.com/detail/123", "https://www.zongheng.com/showchapter/123.html", "https://read.zongheng.com/chapter/123/1.html", "content"},
	} {
		loads := 0
		e.server.novelNet.client = &http.Client{Transport: novelTransport(func(r *http.Request) (*http.Response, error) {
			switch r.URL.String() {
			case fixture.book, fixture.directory:
				return novelResponse(200, `<h1>潮汐来信</h1><ul class="chapter-list"><li><a href="`+fixture.chapter+`">第一章 离岸</a></li></ul>`), nil
			case fixture.chapter:
				loads++
				return novelResponse(200, `<h1>第一章 离岸</h1><div class="`+fixture.node+`"><p>风穿过回廊。</p><p>信已经寄出。</p></div>`), nil
			default:
				t.Fatal("unexpected address")
				return nil, nil
			}
		})}
		body := map[string]any{"url": fixture.book, "novelId": id}
		preview := novelCall[store.NovelCatalog](t, e, "POST", "/preview", body, 200)
		n := novelCall[store.Novel](t, e, "POST", "", body, 200)
		if len(n.Sources) != i+1 || n.Sources[i].Site != preview.Site || len(preview.Chapters) != 1 || loads != 0 {
			t.Fatal("source or lazy loading mismatch", i)
		}
		id = n.ID
		path := "/" + id
		sid := n.Sources[i].ID
		chapter := novelChapters(t, e, path, sid)[0]
		url := path + "/chapters/" + chapter.ID
		for j := 0; j < 2; j++ {
			result := novelCall[store.NovelEntry](t, e, "POST", url, map[string]any{}, 200)
			if result.Text != "风穿过回廊。\n信已经寄出。" || loads != 1 {
				t.Fatal("incorrect text or cache miss", i)
			}
		}
		progress := map[string]any{"sourceId": sid, "chapterId": chapter.ID, "baseRevision": i, "offset": .3, "anchor": "风穿过回廊。"}
		novelCall[store.NovelProgress](t, e, "PUT", path+"/progress", progress, 200)
		latest := novelCall[store.Novel](t, e, "GET", path, nil, 200)
		if latest.SourceID != sid || latest.Progress.ChapterID != chapter.ID || latest.Progress.Revision != int64(i+1) {
			t.Fatal("missed switch", i)
		}
	}
}

func TestNovelSeparateDirectorySupplement(t *testing.T) {
	e := newAuthenticatedTestEnv(t)
	const book = "https://www.69shuba.com/book/456.htm"
	const directory = "https://www.69shuba.com/book/456/"
	const chapter = "https://www.69shuba.com/txt/456/123"
	e.server.novelNet.client = &http.Client{Transport: novelTransport(func(r *http.Request) (*http.Response, error) {
		switch r.URL.String() {
		case book:
			return novelResponse(200, `<h1>海边</h1>`), nil
		case directory:
			return novelResponse(200, `<h1>海边</h1><ul><li><a href="`+chapter+`">风</a></li></ul>`), nil
		default:
			t.Fatal("unexpected outbound")
			return nil, nil
		}
	})}
	n := novelCall[store.Novel](t, e, "POST", "", map[string]any{"url": book}, 200)
	m := manualNovel{Schema: 1, URL: chapter, Title: "海边", Partial: true, Chapters: []manualChapter{{Title: "风", URL: chapter, Text: "潮声。"}}}
	body := map[string]any{"url": chapter, "manual": m, "novelId": n.ID}
	preview := novelCall[store.NovelCatalog](t, e, "POST", "/preview", body, 200)
	if preview.URL != book {
		t.Fatal("alias not resolved", preview.URL)
	}
	saved := novelCall[store.Novel](t, e, "POST", "", body, 200)
	if len(saved.Sources) != 1 || saved.SourceID != n.SourceID || !novelChapters(t, e, "/"+n.ID, n.SourceID)[0].Cached {
		t.Fatal("supplement created a duplicate")
	}
}

func TestNovelSourceTextCacheAndManualLines(t *testing.T) {
	e := newAuthenticatedTestEnv(t)
	first := `<p>旧版已保存。</p>`
	calls := 0
	e.server.novelNet.client = &http.Client{Transport: novelTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		switch r.URL.String() {
		case novelFixture:
			return novelResponse(200, `<h1>潮声</h1><div class="chapter"><a href="p1.html">灯塔</a></div>`), nil
		case novelFixture + "p1.html":
			return novelResponse(200, `<div class="page-content">`+first+`</div><a href="p1_2.html">下一页</a>`), nil
		case novelFixture + "p1_2.html":
			return novelResponse(200, `<div class="page-content">“你好。”<hr>“你好。”</div>`), nil
		default:
			t.Fatal("unexpected fetch")
			return nil, nil
		}
	})}
	n := novelCall[store.Novel](t, e, "POST", "", map[string]any{"url": novelFixture}, 200)
	path := "/" + n.ID
	chapter := path + "/chapters/" + novelChapters(t, e, path, n.SourceID)[0].ID
	read := func() store.NovelEntry {
		return novelCall[store.NovelEntry](t, e, "POST", chapter, map[string]any{}, 200)
	}
	before := read()
	first = `<p>　　秋  雨。</p><div class="ad-box">广告</div><div>“天晴了！”<br><br>“真的。”</div>`
	if copy := read(); copy.Hash != before.Hash || calls != 3 {
		t.Fatal("cache was changed on read")
	}
	novelCall[any](t, e, "DELETE", path+"/cache", nil, 200)
	if current := read(); current.Hash == before.Hash || current.Text != "　　秋  雨。\n“天晴了！”\n\n“真的。”\n“你好。”\n***\n“你好。”" || calls != 5 {
		t.Fatal("chapter structure", current.Text, calls)
	}
	manual := "　　潮声。\r\n\r\n“听。”\r星空。  "
	saved := novelCall[store.NovelEntry](t, e, "POST", chapter, map[string]any{"text": manual}, 200)
	novelCall[any](t, e, "DELETE", path+"/cache", nil, 200)
	if current := read(); current.Hash != saved.Hash || current.Text != "　　潮声。\n\n“听。”\n星空。  " || calls != 5 {
		t.Fatal("manual chapter changed", current.Text, calls)
	}
}

func TestNovelUpstreamFailures(t *testing.T) {
	e := newAuthenticatedTestEnv(t)
	var status int
	var content, marker string
	calls := 0
	e.server.novelNet.client = &http.Client{Transport: novelTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.Header.Get("Cookie")+r.Header.Get("Authorization")+r.Header.Get("Referer") != "" {
			t.Fatal("unexpected credentials")
		}
		resp := novelResponse(status, content)
		resp.Header.Set("Cf-Mitigated", marker)
		resp.Header.Set("Set-Cookie", "secret=upstream-only")
		return resp, nil
	})}
	for i, tc := range []struct {
		status       int
		body, marker string
		expected     int
		code         string
	}{
		{403, "Denied", "", 403, "novel_restricted"},
		{403, "Forbidden", "blocked", 403, "novel_restricted"},
		{403, "", " challenge ", 403, "novel_verification"},
		{403, "<title>Just a moment...</title>", "", 403, "novel_verification"},
		{403, "<script>const captcha = true</script>Access denied", "", 403, "novel_restricted"},
		{429, "Too Many Requests", "", 429, "novel_busy"},
		{429, "<form id=challenge-form></form>", "", 403, "novel_verification"},
		{503, "Temporarily unavailable", "", 502, "novel_unavailable"},
		{503, "<body>请完成人机验证</body>", "", 403, "novel_verification"},
		{503, "<title>人机验证</title>" + strings.Repeat("页", 24000), "", 403, "novel_verification"},
		{503, strings.Repeat("x", 64<<10) + "人机验证", "", 502, "novel_unavailable"},
		{202, "", "", 502, "novel_unavailable"},
		{202, "<div class=cf-chl-running></div>", "", 403, "novel_verification"},
		{200, "", "CHALLENGE", 403, "novel_verification"},
		{200, "<title>安全验证</title>", "", 403, "novel_verification"},
	} {
		status, content, marker = tc.status, tc.body, tc.marker
		resp := e.request("POST", novelPath+"/preview", `{"url":"https://www.69shuba.com/book/79419.htm"}`, "application/json")
		var result struct{ Error struct{ Code string } }
		if resp.Code != tc.expected || json.Unmarshal(resp.Body.Bytes(), &result) != nil || result.Error.Code != tc.code || calls != i+1 || strings.Contains(resp.Body.String(), "upstream-only") || strings.Contains(resp.Header().Get("Set-Cookie"), "upstream-only") {
			t.Fatalf("case %d: HTTP %d code %s, calls %d", i, resp.Code, result.Error.Code, calls)
		}
	}
}

func TestNovelChallengeKeepsCachedAndManualChapters(t *testing.T) {
	e := newAuthenticatedTestEnv(t)
	calls := 0
	e.server.novelNet.client = &http.Client{Transport: novelTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		switch calls {
		case 1:
			return novelResponse(200, `<h1>潮声</h1><div class="chapter"><a href="p1.html">离岸</a><a href="p2.html">来信</a></div>`), nil
		case 2:
			return novelResponse(200, `<div class="page-content">风起。</div>`), nil
		default:
			return novelResponse(403, `<title>人机验证</title>`), nil
		}
	})}
	n := novelCall[store.Novel](t, e, "POST", "", map[string]any{"url": novelFixture}, 200)
	path := "/" + n.ID
	rows := novelChapters(t, e, path, n.SourceID)
	load := func(i int, status int) string {
		return novelCall[store.NovelEntry](t, e, "POST", path+"/chapters/"+rows[i].ID, map[string]any{}, status).Text
	}
	if load(0, 200) != "风起。" {
		t.Fatal("uncached")
	}
	novelCall[any](t, e, "POST", path+"/refresh", map[string]any{"sourceId": n.SourceID}, 403)
	if load(0, 200) != "风起。" || calls != 3 {
		t.Fatal("cached text lost")
	}
	load(1, 403)
	chapter := path + "/chapters/" + rows[1].ID
	novelCall[any](t, e, "GET", chapter, nil, 404)
	novelCall[store.NovelEntry](t, e, "POST", chapter, map[string]any{"text": "灯亮。"}, 200)
	if load(1, 200) != "灯亮。" || calls != 4 {
		t.Fatal("manual chapter lost or fetched again")
	}
}
