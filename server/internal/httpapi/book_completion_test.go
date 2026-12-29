package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"iread/server/internal/reader/epub"
	"iread/server/internal/reader/progress"
	"iread/server/internal/store"
)

func TestBookCompletionAndRestartRevision(t *testing.T) {
	api := newReaderAPIEnv(t)
	book, version := api.insertBook("pdf")
	seedReadingToolPageCount(t, api, book, 8)
	base := "/api/v1/books/" + book
	completion := base + "/completion"
	req := func(method, url, body string, status int) {
		t.Helper()
		readingData[any](t, api.request(method, url, body, true, true, nil), status)
	}
	readingData[any](t, api.request(http.MethodPut, completion, `{"manualFinished":true}`, false, false, nil), http.StatusUnauthorized)
	readingData[any](t, api.request(http.MethodPut, completion, `{"manualFinished":true}`, true, false, nil), http.StatusForbidden)
	req(http.MethodPut, completion, `{"manualFinished":null}`, http.StatusBadRequest)
	req(http.MethodPut, "/api/v1/books/"+strings.Repeat("a", 32)+"/completion", `{"manualFinished":true}`, http.StatusNotFound)
	for range 2 {
		state := readingData[store.BookCompletion](t, api.request(http.MethodPut, completion, `{"manualFinished":true}`, true, true, nil), http.StatusOK)
		if !state.ManualFinished || !state.Finished {
			t.Fatalf("manual completion state: %+v", state)
		}
	}
	var manualCount int
	if err := api.db.QueryRow(`SELECT COUNT(*) FROM reading_completions WHERE book_id = ?`, book).Scan(&manualCount); err != nil || manualCount != 1 {
		t.Fatalf("idempotent manual completion: count=%d %v", manualCount, err)
	}
	if p := readingData[*progress.DTO](t, api.request(http.MethodGet, base+"/progress", "", true, true, nil), http.StatusOK); p != nil {
		t.Fatalf("manual completion must not create a locator: %+v", p)
	}
	result, err := api.store.ListBooks(t.Context(), store.BookListQuery{Limit: 10, ReadingState: "finished"})
	if err != nil || len(result.Books) != 1 || result.Books[0].BookID != book || !result.Books[0].ManualFinished {
		t.Fatalf("manual no-progress book should match library finished filter: %+v %v", result, err)
	}
	assertScope := func(scope string, expected int64) {
		t.Helper()
		actual, err := api.store.CountScope(t.Context(), scope, time.Now())
		if err != nil || actual != expected {
			t.Fatalf("scope %s want %d: %d %v", scope, expected, actual, err)
		}
	}
	assertScope(store.ScopeFinished, 1)
	assertScope(store.ScopeUnread, 0)
	putProgress := func(id, revision string, page, percentage int, extra string) string {
		return fmt.Sprintf(`{"schemaVersion":1,"fileVersion":%q,"format":"pdf","baseRevision":%q,"clientMutationId":%q,
		"locatorType":"pdf-page","locatorPayload":{"locatorVersion":1,"page":%d,"pageOffset":0},"progressPercent":%d%s}`,
			version, revision, id, page, percentage, extra)
	}
	save := func(body string, status int) progress.DTO {
		return readingData[progress.DTO](t, api.request(http.MethodPut, base+"/progress", body, true, true, nil), status)
	}
	save(putProgress("read-first", "0", 1, 0, ""), http.StatusOK)
	finish := putProgress("natural-end", "1", 8, 100, "")
	save(finish, http.StatusOK)
	state := readingData[store.BookCompletion](t, api.request(http.MethodPut, completion, `{"manualFinished":false}`, true, true, nil), http.StatusOK)
	if state.ManualFinished || !state.Finished {
		t.Fatalf("removing manual mark must keep natural finish: %+v", state)
	}
	if err := api.db.QueryRow(`SELECT COUNT(*) FROM reading_completions WHERE book_id = ? AND source='progress'`, book).Scan(&manualCount); err != nil || manualCount != 1 {
		t.Fatalf("natural completion history when initially marked manually: count=%d %v", manualCount, err)
	}
	save(putProgress("not-head", "2", 2, 0, `,"restart":true`), http.StatusUnprocessableEntity)
	viewport := strings.Replace(putProgress("not-viewport-head", "2", 1, 0, `,"restart":true`), `"pageOffset":0`,
		`"pageOffset":0,"relativeViewport":{"x":0.1,"y":0.2,"width":0.8,"height":0.6}`, 1)
	save(viewport, http.StatusUnprocessableEntity)
	save(putProgress("stale-restart", "1", 1, 0, `,"restart":true`), http.StatusConflict)
	request := putProgress("actual-restart", "2", 1, 0, `,"restart":true`)
	start := save(request, http.StatusOK)
	if start.Revision != "3" || start.RestartRevision != start.Revision || start.ProgressPercent != 0 {
		t.Fatalf("accepted restart position: %+v", start)
	}
	assertScope(store.ScopeFinished, 0)
	assertScope(store.ScopeReading, 1)
	assertScope(store.ScopeUnread, 0)
	if repeated := save(request, http.StatusOK); repeated.Revision != start.Revision || repeated.RestartRevision != start.RestartRevision {
		t.Fatalf("same lost-ack restart mutation must replay same revision: %+v", repeated)
	}
	if old := save(finish, http.StatusOK); old.Revision != "2" || old.RestartRevision != "" {
		t.Fatalf("legacy replay must return original acknowledged record: %+v", old)
	}
	save(putProgress("old-tab-borrowed-base", "3", 8, 100, ""), http.StatusConflict)
	save(putProgress("new-tab-advance", "3", 2, 14, `,"restartRevision":"3"`), http.StatusOK)
	if progressAfter := readingData[progress.DTO](t, api.request(http.MethodGet, base+"/progress", "", true, true, nil), http.StatusOK); progressAfter.Revision != "4" || progressAfter.RestartRevision != "3" {
		t.Fatalf("ordinary saving after actual restart: %+v", progressAfter)
	}
	for _, table := range []string{"reading_sessions", "reading_closes", "reading_coverage"} {
		var count int
		if err := api.db.QueryRow(fmt.Sprintf(`SELECT COUNT(*) FROM %s`, table)).Scan(&count); err != nil || count != 0 {
			t.Fatalf("completion commands must not write %s: %d %v", table, count, err)
		}
	}
}

func TestBookCompletionDetailReloadUsesLibraryProjection(t *testing.T) {
	env := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	reader, err := NewReaderDataHandlers(ReaderDataOptions{Store: env.store, RequireAuth: allowAllMiddleware, RequireCSRF: allowAllMiddleware})
	if err != nil {
		t.Fatal(err)
	}
	reader.RegisterReaderDataRoutes(env.mux)
	imported := env.upload("completion.epub", []byte("isolated completion sample"))
	book := *imported.BookID
	base := "/api/v1/books/" + book
	mark := func(on bool) {
		t.Helper()
		body := fmt.Appendf(nil, `{"manualFinished":%t}`, on)
		readingData[store.BookCompletion](t, env.request(http.MethodPut, base+"/completion", body, "application/json"), http.StatusOK)
	}
	assertDetail := func(finished, manual, hasProgress bool) {
		t.Helper()
		got := readingData[struct {
			Finished       *bool        `json:"finished"`
			ManualFinished *bool        `json:"manualFinished"`
			Progress       *progressDTO `json:"progress"`
		}](t, env.request(http.MethodGet, base, nil, ""), http.StatusOK)
		if got.Finished == nil || got.ManualFinished == nil || *got.Finished != finished || *got.ManualFinished != manual || (got.Progress != nil) != hasProgress {
			t.Fatalf("detail reload: %+v, want finished=%t manual=%t progress=%t", got, finished, manual, hasProgress)
		}
	}
	mark(true)
	assertDetail(true, true, false)
	mark(false)
	assertDetail(false, false, false)
	mark(true)
	env.putBookProgress(book, 0, 100, "epub-cfi", `{"spineIndex":1}`)
	assertDetail(true, true, true)
	mark(false)
	assertDetail(true, false, true)
}

func TestReadingRestartRequiresCanonicalEpubStart(t *testing.T) {
	api := newReaderAPIEnv(t)
	book, version := api.insertBook("epub")
	first := epub.SpineItem{Index: 1, ResourceID: strings.Repeat("b", 32), Href: "chapter.xhtml", Linear: true}
	cover := epub.SpineItem{Index: 0, ResourceID: strings.Repeat("c", 32), Href: "cover.xhtml"}
	manifest, err := json.Marshal(epub.Manifest{SchemaVersion: 1, BookID: book, FileVersion: version, Format: "epub",
		ReadingCapabilities: epub.ReadingCapabilities{CanRead: true}, FormatData: epub.FormatData{Spine: []epub.SpineItem{cover, first}}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := api.store.UpsertBookManifest(t.Context(), store.BookManifest{BookID: book, FileVersion: version, Format: "epub", ManifestJSON: manifest}); err != nil {
		t.Fatal(err)
	}
	save := func(id, base, kind, locator, extra string, status int) progress.DTO {
		t.Helper()
		body := fmt.Sprintf(`{"schemaVersion":1,"fileVersion":%q,"format":"epub","baseRevision":%q,"clientMutationId":%q,
			"locatorType":%q,"locatorPayload":%s,"progressPercent":0%s}`, version, base, id, kind, locator, extra)
		return readingData[progress.DTO](t, api.request(http.MethodPut, "/api/v1/books/"+book+"/progress", body, true, true, nil), status)
	}
	anchor := func(section epub.SpineItem, tail string) string {
		return fmt.Sprintf(`{"locatorVersion":1,"spineIndex":%d,"resourceId":%q,"href":%q,"chapterProgress":0%s}`,
			section.Index, section.ResourceID, section.Href, tail)
	}
	canonical := anchor(first, `,"anchorId":null,"textQuote":null`)
	save("first-section-middle", "0", "epub-cfi", anchor(first, `,"cfi":"epubcfi(/6/4!/4/80/1:145)"`), `,"restart":true`, http.StatusUnprocessableEntity)
	save("wrong-cover", "0", "epub-anchor", anchor(cover, `,"anchorId":null`), `,"restart":true`, http.StatusUnprocessableEntity)
	save("head-with-fragment", "0", "epub-anchor", anchor(first, `,"anchorId":"middle"`), `,"restart":true`, http.StatusUnprocessableEntity)
	save("ordinary-unconfirmed-head", "0", "epub-anchor", canonical, "", http.StatusUnprocessableEntity)
	actual := save("valid-head", "0", "epub-anchor", canonical, `,"restart":true`, http.StatusOK)
	if actual.LocatorType != "epub-anchor" || actual.RestartRevision != "1" || actual.ProgressPercent != 0 {
		t.Fatalf("confirmed canonical head: %+v", actual)
	}
	if repeated := save("same-head-after-exit", "1", "epub-anchor", canonical, `,"restartRevision":"1"`, http.StatusOK); repeated.Revision != "2" || repeated.ProgressPercent != 0 {
		t.Fatalf("same confirmed head after exit: %+v", repeated)
	}
}

func TestReadingResetAndUndo(t *testing.T) {
	api := newReaderAPIEnv(t)
	book, version := api.insertBook("pdf")
	seedReadingToolPageCount(t, api, book, 8)
	base := "/api/v1/books/" + book
	save := func(id, revision string, code int) progress.DTO {
		body := fmt.Sprintf(`{"schemaVersion":1,"fileVersion":%q,"format":"pdf","baseRevision":%q,"clientMutationId":%q,"locatorType":"pdf-page","locatorPayload":{"locatorVersion":1,"page":8,"pageOffset":0},"progressPercent":100}`, version, revision, id)
		return readingData[progress.DTO](t, api.request("PUT", base+"/progress", body, true, true, nil), code)
	}
	save("finish", "0", 200)
	readingData[store.BookCompletion](t, api.request("PUT", base+"/completion", `{"manualFinished":true}`, true, true, nil), 200)
	path := base + "/reading-reset"
	state := readingData[store.ReadingReset](t, api.request("GET", path, "", true, false, nil), 200)
	apply := func(action string) {
		body := fmt.Sprintf(`{"action":%q,"fileVersion":%q,"baseRevision":%q}`, action, version, state.BaseRevision)
		state = readingData[store.ReadingReset](t, api.request("POST", path, body, true, true, nil), 200)
		if api.request("POST", path, body, true, true, nil).Code != 409 {
			t.Fatal("accepted stale reset")
		}
	}
	apply("reset")
	if !state.CanUndo || !state.Cleared {
		t.Fatal("missing undo")
	}
	if n, err := api.store.CountScope(t.Context(), store.ScopeFinished, time.Now()); err != nil || n != 1 {
		t.Fatal("lost manual completion")
	}
	apply("undo")
	if saved := readingData[progress.DTO](t, api.request("GET", base+"/progress", "", true, false, nil), 200); saved.Revision != "3" || saved.ProgressPercent != 100 {
		t.Fatal("lost position")
	}
	apply("unread")
	if n, err := api.store.CountScope(t.Context(), store.ScopeUnread, time.Now()); err != nil || n != 1 {
		t.Fatal("unread state")
	}
	var n int
	if err := api.db.QueryRow("SELECT count(*) FROM reading_completions WHERE book_id=?", book).Scan(&n); err != nil || n != 2 {
		t.Fatal("lost history")
	}
	apply("undo")
	apply("unread")
	save("finish", "0", 409)
	save("stale", "1", 409)
	if newest := save("new", "0", 200); newest.Revision != "7" {
		t.Fatal("revision reused")
	}
	if readingData[store.ReadingReset](t, api.request("GET", path, "", true, false, nil), 200).CanUndo {
		t.Fatal("stale snapshot")
	}
}
