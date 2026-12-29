package httpapi

import (
	"encoding/xml"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestDeviceCatalogAndRevocation(t *testing.T) {
	env, start := newRealIndexingTestEnv(t)
	start()
	upload := env.uploadReaderFile(t, "书&名.txt", []byte("example"))
	waitIndexReady(t, env, *upload.TaskID, *upload.BookID)
	created := env.request(http.MethodPost, "/api/v1/devices", `{"name":"Reader"}`, "application/json")
	device := readingData[struct{ ID, Password string }](t, created, 201)
	if device.Password == "" || strings.Contains(env.request(http.MethodGet, "/api/v1/devices", "", "").Body.String(), device.Password) {
		t.Fatal("device credentials exposed")
	}
	get := func(target string) *httptest.ResponseRecorder {
		request := httptest.NewRequest(http.MethodGet, target, nil)
		request.SetBasicAuth(device.ID, device.Password)
		result := httptest.NewRecorder()
		env.handler.ServeHTTP(result, request)
		return result
	}
	if env.request(http.MethodGet, "/opds", "", "").Code != 401 || get("/api/v1/books").Code != 401 {
		t.Fatal("device authorization boundary")
	}
	response := get("/opds")
	var feed catalogFeed
	if response.Code != 200 || xml.Unmarshal(response.Body.Bytes(), &feed) != nil || len(feed.Entries) != 1 || feed.Entries[0].Title != "书&名" {
		t.Fatalf("bad catalog %d %s", response.Code, response.Body)
	}
	url := feed.Entries[0].Link.Href
	if body := get(url).Body.String(); body != "example" {
		t.Fatal("incorrect original")
	}
	for _, action := range []string{"trash", "restore"} {
		if _, err := env.store.BatchBooks(t.Context(), []string{*upload.BookID}, action, "", time.Now()); err != nil {
			t.Fatal(err)
		}
		if (get(url).Code == 404) != (action == "trash") {
			t.Fatal("trash device state")
		}
	}
	if err := env.store.SetContentPrivacy(t.Context(), *upload.BookID, true); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(get("/opds").Body.String(), *upload.BookID) || get(url).Code != 404 {
		t.Fatal("private book exposed")
	}
	if env.request(http.MethodDelete, "/api/v1/devices/"+device.ID, "", "").Code != 204 || get("/opds").Code != 401 {
		t.Fatal("device not revoked")
	}
}

func TestDeviceKOReaderKobo(t *testing.T) {
	env, start := newRealIndexingTestEnv(t)
	start()
	upload := env.uploadReaderFile(t, "书.txt", []byte("book body"))
	waitIndexReady(t, env, *upload.TaskID, *upload.BookID)
	create := func(kind string) struct{ ID, Password string } {
		more := ""
		if kind == "kobo" {
			more = `,"bookId":"` + *upload.BookID + `"`
		}
		return readingData[struct{ ID, Password string }](t, env.request("POST", "/api/v1/devices", `{"name":"test","kind":"`+kind+`"`+more+`}`, "application/json"), 201)
	}
	ko := create("koreader")
	call := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("X-Auth-User", ko.ID)
		req.Header.Set("X-Auth-Key", koUserKey(ko.Password))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.SetBasicAuth(ko.ID, ko.Password)
		res := httptest.NewRecorder()
		env.handler.ServeHTTP(res, req)
		return res
	}
	if call("GET", "/opds", "").Code != 401 || call("GET", "/kosync/users/auth", "").Code != 200 {
		t.Fatal("device scope")
	}
	const path = "/kosync/syncs/progress"
	doc := strings.Repeat("1", 32)
	body := `{"device":"reader","device_id":"a","progress":"loc","document":"` + doc + `","percentage":0.8}`
	if call("PUT", path, body).Code != 200 || !strings.Contains(call("GET", path+"/"+doc, "").Body.String(), "loc") {
		t.Fatal("sync failed")
	}
	if !strings.Contains(env.request("GET", "/api/v1/devices/"+ko.ID+"/progress", "", "").Body.String(), doc) {
		t.Fatal("preview failed")
	}
	env.request("DELETE", "/api/v1/devices/"+ko.ID, "", "")
	if call("GET", path+"/"+doc, "").Code != 401 {
		t.Fatal("revoke")
	}
	k := create("kobo")
	fetch := func() *httptest.ResponseRecorder { return call("POST", "/kobo", "code="+k.Password) }
	res := fetch()
	if res.Body.String() != "book body" || fetch().Code != 403 {
		t.Fatalf("single use: %d %s", res.Code, res.Body)
	}
	k = create("kobo")
	if err := env.store.SetContentPrivacy(t.Context(), *upload.BookID, true); err != nil || fetch().Code != 403 {
		t.Fatal("late privacy change")
	}
}

func TestKOPreviewPullPushAndConflict(t *testing.T) {
	env, start := newRealIndexingTestEnv(t)
	start()
	book := env.uploadReaderFile(t, "sync.pdf", buildRealPDF(t, "同步", "", 3))
	waitIndexReady(t, env, *book.TaskID, *book.BookID)
	ko := readingData[struct{ ID, Password string }](t, env.request("POST", "/api/v1/devices", `{"name":"test","kind":"koreader"}`, "application/json"), 201)
	doc := strings.Repeat("b", 32)
	call := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("X-Auth-User", ko.ID)
		req.Header.Set("X-Auth-Key", koUserKey(ko.Password))
		rec := httptest.NewRecorder()
		env.handler.ServeHTTP(rec, req)
		return rec
	}
	put := func(page string) {
		if out := call("PUT", "/kosync/syncs/progress", `{"document":"`+doc+`","progress":`+page+`,"percentage":0.4}`); out.Code != 200 {
			t.Fatal(out.Body.String())
		}
	}
	exchange := func(action, token string, code int) koComparison {
		t.Helper()
		return readingData[koComparison](t, env.request("POST", "/api/v1/devices/"+ko.ID+"/exchange", `{"bookId":"`+*book.BookID+`","document":"`+doc+`","action":"`+action+`","token":"`+token+`"}`, "application/json"), code)
	}
	put("1")
	c := exchange("preview", "", 200)
	if !c.CanPull || c.CanPush || c.RemotePage != 1 {
		t.Fatalf("preview %+v", c)
	}
	c = exchange("pull", c.Token, 200)
	if c.LocalPage != 1 || !c.CanPush {
		t.Fatalf("pull %+v", c)
	}
	assertLocal := func(want float64) {
		local := readingData[struct{ ProgressPercent float64 }](t, env.request("GET", "/api/v1/books/"+*book.BookID+"/progress", "", ""), 200)
		if local.ProgressPercent != want {
			t.Fatalf("percent %v; expected %v", local.ProgressPercent, want)
		}
	}
	assertLocal(0)
	put("2")
	c = exchange("pull", exchange("preview", "", 200).Token, 200)
	assertLocal(50)
	put("3")
	exchange("push", c.Token, 409)
	c = exchange("preview", "", 200)
	c = exchange("push", c.Token, 200)
	if c.RemotePage != 2 || !strings.Contains(call("GET", "/kosync/syncs/progress/"+doc, "").Body.String(), `"progress":2`) {
		t.Fatal("push failed")
	}
	if err := env.store.SetContentPrivacy(t.Context(), "", true); err != nil {
		t.Fatal(err)
	}
	exchange("pull", c.Token, 403)
}
