package httpapi

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"iread/server/internal/library"
)

const recentReadingEndpoint = "/api/v1/reading/recent"

func readingCloseEndpoint(id string) string { return "/api/v1/books/" + id + "/last-closed" }

func TestRecentReadingKeepsCloseAndProgressIndependent(t *testing.T) {
	env := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	closed := *env.upload("closed.epub", []byte("book with progress then closed")).BookID
	legacy := *env.upload("legacy.epub", []byte("old progress only")).BookID
	closeOnly := *env.upload("close-only.epub", []byte("opened without changing locator")).BookID
	older := *env.upload("older.epub", []byte("fourth activity outside homepage")).BookID
	_ = env.upload("unread.epub", []byte("never opened"))
	indexDB, err := sql.Open("sqlite", filepath.Join(filepath.Dir(env.booksDir), "db", "iread.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = indexDB.Close() })
	if _, err := indexDB.Exec(`UPDATE books SET status = 'ready'`); err != nil {
		t.Fatal(err)
	}

	list := func() []recentReadingDTO {
		t.Helper()
		response := env.request(http.MethodGet, recentReadingEndpoint, nil, "")
		if response.Code != http.StatusOK {
			t.Fatalf("GET recent: %d %s", response.Code, response.Body)
		}
		return decodeLibraryData[[]recentReadingDTO](t, response)
	}
	if got := list(); got == nil || len(got) != 0 {
		t.Fatalf("books without activity should return []: %v", got)
	}
	progress := env.putBookProgress(closed, 0, 35, "epub-cfi", `{"cfi":"epubcfi(/6/4)"}`)
	legacyProgress := env.putBookProgress(legacy, 0, 70, "epub-cfi", `{"cfi":"epubcfi(/6/6)"}`)
	if got := list(); len(got) != 2 || got[0].LastClosedAt != nil || got[1].LastClosedAt != nil {
		t.Fatalf("legacy progress must not fabricate closes: %+v", got)
	}

	env.clock.mu.Lock()
	env.clock.now = legacyProgress.UpdatedAt.Add(2 * time.Minute)
	env.clock.mu.Unlock()
	put := func(bookID string, closedAt time.Time) {
		t.Helper()
		body := fmt.Appendf(nil, `{"closedAt":%q}`, closedAt.Format(time.RFC3339Nano))
		response := env.request(http.MethodPut, readingCloseEndpoint(bookID), body, "application/json")
		if response.Code != http.StatusNoContent || response.Body.Len() != 0 {
			t.Fatalf("PUT close: %d %s", response.Code, response.Body)
		}
	}
	closedAt := legacyProgress.UpdatedAt.Add(time.Second)
	put(closed, closedAt.In(time.FixedZone("fixture", 8*60*60)))
	put(closed, closedAt.Add(-time.Nanosecond))
	put(closed, closedAt)
	put(older, legacyProgress.UpdatedAt.Add(-time.Minute))
	put(closeOnly, closedAt.Add(time.Nanosecond))

	got := list()
	if len(got) != 3 || got[0].Book.BookID != closeOnly || got[1].Book.BookID != closed || got[2].Book.BookID != legacy {
		t.Fatalf("unexpected recent-reading sequence: %+v", got)
	}
	if got[0].Book.Progress != nil || got[0].LastClosedAt == nil ||
		got[1].LastClosedAt == nil || *got[1].LastClosedAt != closedAt.UTC().Format(time.RFC3339Nano) ||
		got[1].LatestActivityAt != *got[1].LastClosedAt || got[2].LastClosedAt != nil ||
		got[2].LatestActivityAt != legacyProgress.UpdatedAt.Format(time.RFC3339Nano) {
		t.Fatalf("wrong close/last activity values: %+v", got)
	}
	after, err := env.store.GetReadingProgress(context.Background(), closed)
	if err != nil || after == nil || after.Revision != progress.Revision ||
		after.ProgressPercent != progress.ProgressPercent || string(after.LocatorPayload) != string(progress.LocatorPayload) ||
		!after.UpdatedAt.Equal(progress.UpdatedAt) {
		t.Fatalf("close changed saved progress: err=%v progress=%+v", err, after)
	}
	// The library's existing sort still only considers saved progress.
	library := env.getList(t, "/api/v1/books?sort=recent-read")
	if library.Data[0].Progress == nil || library.Data[1].Progress == nil || library.Data[2].Progress != nil {
		t.Fatalf("library sort began considering closes: %+v", library.Data)
	}
}

func TestRecentReadingRequiresAuthAndCloseRequiresCSRF(t *testing.T) {
	bookID := strings.Repeat("f", 32)
	path := readingCloseEndpoint(bookID)
	body := fmt.Sprintf(`{"closedAt":%q}`, time.Now().UTC().Format(time.RFC3339Nano))
	env := newTestEnv(t)
	service, err := library.NewService(library.Config{Store: env.store, BooksDir: env.dirs[0], CacheDir: env.dirs[2]})
	if err != nil {
		t.Fatal(err)
	}
	env.server.libraryHandlers, err = NewLibraryHandlers(LibraryOptions{
		Service: service, Store: env.store, RequireAuth: env.server.RequireAuth, RequireCSRF: env.server.RequireCSRF,
	})
	if err != nil {
		t.Fatal(err)
	}
	env.handler = env.server.Handler()
	if response := env.request(http.MethodGet, recentReadingEndpoint, "", ""); response.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous recent status = %d", response.Code)
	}
	if response := env.request(http.MethodPut, path, body, "application/json"); response.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous close status = %d", response.Code)
	}
	env.setupAdmin(t, testAdminPassword)
	for _, mutate := range []func(*http.Request){
		func(request *http.Request) { request.Header.Del("X-CSRF-Token") },
		func(request *http.Request) { request.Header.Set("Origin", "https://example.invalid") },
	} {
		if response := env.do(http.MethodPut, path, body, "application/json", mutate); response.Code != http.StatusForbidden {
			t.Fatalf("unprotected close status = %d (%s)", response.Code, response.Body)
		}
	}
	if response := env.request(http.MethodPut, path, body, "application/json"); response.Code != http.StatusNotFound ||
		!strings.Contains(response.Body.String(), "book_missing") {
		t.Fatalf("missing book status = %d (%s)", response.Code, response.Body)
	}
	for _, invalid := range []string{`{}`, `{"closedAt":"yesterday"}`, `{"closedAt":"1969-01-01T00:00:00Z"}`,
		`{"closedAt":"2999-01-01T00:00:00Z"}`, body + `{}`, `{"closedAt":"2026-01-01T00:00:00Z","position":5}`} {
		if response := env.request(http.MethodPut, path, invalid, "application/json"); response.Code != http.StatusBadRequest || !json.Valid(response.Body.Bytes()) {
			t.Fatalf("invalid close status = %d (%s)", response.Code, response.Body)
		}
	}
}
