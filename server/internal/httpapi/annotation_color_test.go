package httpapi

import (
	"fmt"
	"iread/server/internal/store"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestReadingAnnotationScopeColorAndOldCAS(t *testing.T) {
	api := newReaderAPIEnv(t)
	book, version := api.insertBook("pdf")
	seedReadingToolPageCount(t, api, book, 4)
	path := "/api/v1/books/" + book + "/annotations"
	req := func(method, url, body string) *httptest.ResponseRecorder {
		return api.request(method, url, body, true, true, nil)
	}
	put := func(fields string, status int) store.ReadingAnnotation {
		t.Helper()
		body := fmt.Sprintf(`{"fileVersion":%q,"locatorType":"pdf-page","locatorPayload":{"locatorVersion":1,"page":1,"pageOffset":0},"rects":[{"page":1,"left":1,"bottom":0,"right":5,"top":2},{"page":2,"left":1,"bottom":0,"right":3,"top":2}],"quote":"两页选段",%s}`, version, fields)
		return readingData[store.ReadingAnnotation](t, req("PUT", path, body), status)
	}
	initial := put(`"field":"highlighted","value":true,"color":"pink"`, 200)
	if initial.Color != "pink" {
		t.Fatal("wrong initial color")
	}
	item := fmt.Sprintf("%s/%d", path, initial.ID)
	for _, color := range []string{"red", "", "#fff"} {
		readingData[any](t, req("PUT", item, fmt.Sprintf(`{"color":%q}`, color)), 400)
	}
	readingData[any](t, req("PUT", item, `{"color":"green"}`), 200)
	old := fmt.Sprintf(`"expected":{"id":%d,"highlighted":true,"saved":false,"note":""},"desired":{"highlighted":true,"saved":true,"note":"批注"}`, initial.ID)
	put(strings.Replace(old, `"note":""`, `"note":"","color":"pink"`, 1), 409)
	if updated := put(old, 200); updated.Color != "green" || !updated.Saved {
		t.Fatal("older offline client overwrote color")
	}
	newer := fmt.Sprintf(`"expected":{"id":%d,"highlighted":true,"saved":true,"note":"批注","color":"green"},"desired":{"highlighted":true,"saved":true,"note":"批注","color":"blue"}`, initial.ID)
	if updated := put(newer, 200); updated.Color != "blue" {
		t.Fatal("CAS color")
	}
	put(newer, 409)
	for q, n := range map[string]int{"page=1": 1, "page=2": 1, "page=3": 0, "id=1000000": 0, fmt.Sprintf("id=%d", initial.ID): 1} {
		res := readingData[struct{ Items []store.ReadingAnnotation }](t, req("GET", path+"?"+q, ""), 200)
		if res.Items == nil || len(res.Items) != n {
			t.Errorf("query %q %v", q, res)
		}
	}
	for _, q := range []string{"page=1&spineIndex=0", "page=1&page=2", "id=0", "page=0", "spineIndex=-1"} {
		readingData[any](t, req("GET", path+"?"+q, ""), 400)
	}
	entries := "/api/v1/reading-entries?view=all&bookId=" + book
	for _, q := range []string{"&color=blue&type=highlight", "&type=note&q=批注", "&type=saved"} {
		got := readingData[struct {
			Counts store.EntryCounts
			Items  []store.ReadingEntry
		}](t, req("GET", entries+q, ""), 200)
		if got.Counts != (store.EntryCounts{Total: 1, Saved: 1, Notes: 1, Highlighted: 1}) || len(got.Items) != 1 || got.Items[0].Selection.Color != "blue" {
			t.Errorf("%s: %+v", q, got)
		}
	}
	for _, q := range []string{"&color=red", "&type=unknown"} {
		readingData[any](t, req("GET", entries+q, ""), 400)
	}
	epub, version := api.insertBook("epub")
	path = "/api/v1/books/" + epub + "/annotations"
	readingData[any](t, req("PUT", path, fmt.Sprintf(`{"fileVersion":%q,"locatorType":"epub-cfi","locatorPayload":{"locatorVersion":1,"spineIndex":0,"href":"ch.xhtml","cfi":"epubcfi(/6/2!/4/2:0)","chapterProgress":0},"rects":[],"quote":"文字","field":"highlighted","value":true}`, version)), 200)
	for q, n := range map[string]int{"spineIndex=0": 1, "spineIndex=1": 0} {
		got := readingData[struct{ Items []store.ReadingAnnotation }](t, req("GET", path+"?"+q, ""), 200)
		if len(got.Items) != n {
			t.Fatal("epub", q)
		}
	}
}

func TestComicPageNoteAndOfflineConflict(t *testing.T) {
	api := newReaderAPIEnv(t)
	for _, format := range []string{"cbz", "cbr"} {
		book, ver := api.insertBook(format)
		seedReadingToolPageCount(t, api, book, 3)
		path := "/api/v1/books/" + book + "/annotations"
		write := func(page int, offset, fields string, code int) *store.ReadingAnnotation {
			t.Helper()
			body := fmt.Sprintf(`{"fileVersion":%q,"locatorType":"comic-page","locatorPayload":{"locatorVersion":1,"page":%d,"pageOffset":%s,"direction":"rtl","mode":"double","fit":"width"},"rects":[],%s}`, ver, page, offset, fields)
			return readingData[*store.ReadingAnnotation](t, api.request("PUT", path, body, true, true, nil), code)
		}
		const create = `"expected":{"id":0,"saved":false,"highlighted":false,"note":"","color":"yellow"},"desired":{"highlighted":false,"saved":false,"note":"页注","color":"yellow"}`
		write(4, "0", create, 400)
		write(1, "0", `"field":"highlighted","value":true`, 400)
		row := write(2, "0", create, 200)
		if row.Quote != "第 2 页" || row.Note != "页注" {
			t.Fatalf("%+v", row)
		}
		write(2, "0.6", create, 409)
		if got := write(2, "0.8", `"field":"saved","value":true`, 200); got.ID != row.ID || got.Note != "页注" {
			t.Fatal("page identity")
		}
		got := readingData[struct{ Items []store.ReadingAnnotation }](t, api.request("GET", path+"?page=2", "", true, false, nil), 200)
		if len(got.Items) != 1 || !got.Items[0].Saved {
			t.Fatal("page filter")
		}
	}
}
