package httpapi

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"iread/server/internal/store"
)

func TestBookDetailsReviewPartialUpdateAndAuthorization(t *testing.T) {
	env := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	book := *env.upload("Details.epub", []byte("book detail review fixture")).BookID
	base := "/api/v1/books/" + book
	get := func() bookDetailDTO {
		t.Helper()
		return readingData[bookDetailDTO](t, env.request(http.MethodGet, base, nil, ""), http.StatusOK)
	}
	if initial := get(); initial.PersonalReview == nil || initial.PersonalReview.Rating != nil || initial.PersonalReview.Review != nil {
		t.Fatalf("empty personal review: %+v", initial.PersonalReview)
	}
	for _, item := range []struct {
		raw    string
		status int
	}{
		{`{"rating":0}`, 422}, {`{"rating":1.5}`, 422}, {`{"rating":3,"rating":4}`, 400},
		{`{"rating":3} {}`, 400}, {`{"review":"  "}`, 422}, {`{"format":"epub"}`, 422}, {`{}`, 422},
	} {
		readingData[any](t, env.request(http.MethodPatch, base+"/review", []byte(item.raw), "application/json"), item.status)
	}
	readingData[any](t, env.request(http.MethodPatch, "/api/v1/books/"+strings.Repeat("c", 32)+"/review",
		[]byte(`{"rating":4}`), "application/json"), http.StatusNotFound)
	for _, access := range []struct {
		auth Middleware
		csrf Middleware
		code int
	}{{nil, nil, 401}, {allowAllMiddleware, denyCSRFMiddleware, 403}} {
		handler, err := NewLibraryHandlers(LibraryOptions{Service: env.service, Store: env.store, RequireAuth: access.auth, RequireCSRF: access.csrf})
		if err != nil {
			t.Fatal(err)
		}
		mux := http.NewServeMux()
		handler.RegisterLibraryRoutes(mux)
		request := httptest.NewRequest(http.MethodPatch, base+"/review", strings.NewReader(`{"rating":4}`))
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, request)
		readingData[any](t, response, access.code)
	}
	type result = store.PersonalBookReview
	patch := func(raw string) result {
		t.Helper()
		return readingData[result](t, env.request(http.MethodPatch, base+"/review", []byte(raw), "application/json"), http.StatusOK)
	}
	patch(`{"rating":4}`)
	response := patch(`{"review":"首行\r\n次行 <b>按原文字保存</b>"}`)
	if response.Rating == nil || *response.Rating != 4 || response.Review == nil || *response.Review != "首行\n次行 <b>按原文字保存</b>" {
		t.Fatalf("partial review loses existing rating or text: %+v", response)
	}
	patched := patch(`{"rating":null}`)
	if patched.Rating != nil || patched.Review == nil || *patched.Review != *response.Review {
		t.Fatalf("clearing rating discarded review: %+v", patched)
	}
	patch(`{"review":null}`)
	if final := get(); final.PersonalReview == nil || *final.PersonalReview != (result{}) {
		t.Fatalf("clearing review did not survive detail reload: %+v", final.PersonalReview)
	}
}

func TestBookDetailsReadingLogAndLocalRelations(t *testing.T) {
	env := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	book := *env.upload("Root.epub", []byte("reading-log root book")).BookID
	related := *env.upload("Related.epub", []byte("reading-log related book")).BookID
	other := *env.upload("Other.epub", []byte("unrelated reading-log book")).BookID
	ctx := t.Context()
	for _, id := range []string{book, related} {
		if _, err := env.store.SetManualBookMetadata(ctx, id, map[string]any{"series": "合成系列", "authors": []string{"合成作者"}}); err != nil {
			t.Fatal(err)
		}
	}
	shelf := strings.Repeat("b", 32)
	if _, err := env.store.CreateCollection(ctx, store.CreateCollectionParams{CollectionID: shelf, Name: "合成书架", Now: env.clock.Now()}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{book, related} {
		if _, err := env.store.ReplaceBookCollections(ctx, id, []string{shelf}, env.clock.Now()); err != nil {
			t.Fatal(err)
		}
	}
	base := "/api/v1/books/" + book
	hits := readingData[[]struct {
		BookID  string   `json:"bookId"`
		Reasons []string `json:"reasons"`
	}](t, env.request(http.MethodGet, base+"/related", nil, ""), http.StatusOK)
	if len(hits) != 1 || hits[0].BookID != related || !slices.Equal(hits[0].Reasons, []string{"series", "author", "shelf"}) {
		t.Fatalf("mixed local relations = %+v", hits)
	}
	empty := readingData[[]any](t, env.request(http.MethodGet, "/api/v1/books/"+other+"/related", nil, ""), http.StatusOK)
	if empty == nil || len(empty) != 0 {
		t.Fatalf("unrelated books must produce an empty array: %+v", empty)
	}
	start := env.clock.Now().Add(-time.Hour)
	ended := start.Add(2 * time.Minute)
	var sessions []readingSessionDTO
	for i, id := range []string{book, book, other} {
		body := fmt.Appendf(nil, `{"bookId":%q,"profile":"web","startedAt":%q,"endedAt":%q,"durationSeconds":%d,"pagesDelta":%d}`,
			id, start.Format(time.RFC3339), ended.Format(time.RFC3339), 20+i, i)
		sessions = append(sessions, readingData[readingSessionDTO](t,
			env.request(http.MethodPost, "/api/v1/reading/sessions", body, "application/json"), http.StatusCreated))
	}
	if _, err := env.store.SetManualBookCompletion(ctx, book, true); err != nil {
		t.Fatal(err)
	}
	detail := readingData[bookDetailDTO](t, env.request(http.MethodGet, base, nil, ""), http.StatusOK)
	if detail.ReadingActivity == nil || detail.ReadingActivity.TotalSeconds != 41 ||
		detail.ReadingActivity.LastCompletion == nil || detail.ReadingActivity.LastCompletion.Source != "manual" {
		t.Fatalf("book detail activity: %+v", detail.ReadingActivity)
	}
	type page struct {
		Items []readingSessionDTO `json:"items"`
		Next  *string             `json:"nextCursor"`
	}
	first := readingData[page](t, env.request(http.MethodGet, base+"/reading-log?limit=1", nil, ""), http.StatusOK)
	if len(first.Items) != 1 || first.Next == nil || first.Items[0].BookID != book ||
		first.Items[0].StartedAt != sessions[0].StartedAt || first.Items[0].EndedAt != sessions[0].EndedAt {
		t.Fatalf("first book reading-log page: %+v", first)
	}
	cursor := url.QueryEscape(*first.Next)
	second := readingData[page](t, env.request(http.MethodGet, base+"/reading-log?limit=1&cursor="+cursor, nil, ""), http.StatusOK)
	if len(second.Items) != 1 || second.Items[0].SessionID >= first.Items[0].SessionID || second.Next != nil ||
		second.Items[0].DurationSeconds+first.Items[0].DurationSeconds != 41 {
		t.Fatalf("second book reading-log page: %+v", second)
	}
	readingData[any](t, env.request(http.MethodGet, "/api/v1/books/"+other+"/reading-log?cursor="+cursor, nil, ""), http.StatusBadRequest)
	readingData[any](t, env.request(http.MethodGet, "/api/v1/books/"+strings.Repeat("c", 32)+"/reading-log", nil, ""), http.StatusNotFound)
}

func TestBookReadingLogFullSummaryAndScope(t *testing.T) {
	env := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	book := *env.upload("summary.epub", []byte("summary tests")).BookID
	base := "/api/v1/books/" + book + "/reading-log?"
	type logPage struct {
		Items      []readingSessionDTO
		Summary    *store.LogSummary
		Trend      []store.LogDay
		NextCursor *string
	}
	read := func(q string, status int) logPage {
		t.Helper()
		return readingData[logPage](t, env.request("GET", base+q, nil, ""), status)
	}
	empty := read("", 200)
	if empty.Summary == nil || empty.Summary.FirstAt != nil || empty.Trend == nil || len(empty.Trend) != 0 {
		t.Fatal("invalid empty log")
	}
	// 第一条跨上海午夜，第二条与第一条结束时间相同，第三条跨天。
	midnight := time.Date(2024, 2, 29, 16, 0, 0, 0, time.UTC)
	for i, sec := range []int64{40, 80, 20} {
		end := midnight
		if i == 2 {
			end = end.Add(24 * time.Hour)
		}
		_, err := env.store.CreateReadingSession(t.Context(), store.CreateReadingSessionParams{BookID: book, Profile: "web", SessionID: fmt.Sprintf("%032x", i+1), StartedAt: end.Add(-time.Duration(sec) * time.Second), EndedAt: end, DurationSeconds: sec, PagesDelta: int64(i + 1), Now: end})
		if err != nil {
			t.Fatal(err)
		}
	}
	q := "sort=duration&limit=1&tz=Asia%2FShanghai"
	first := read(q, 200)
	summary := first.Summary
	if len(first.Items) != 1 || first.Items[0].DurationSeconds != 80 || first.NextCursor == nil || summary.TotalSessions != 3 || summary.TotalPages != 6 || summary.TotalSeconds != 140 || summary.AverageSeconds != 47 || summary.LongestSeconds != 80 || summary.ActiveDays != 2 || !summary.FirstAt.Equal(midnight.Add(-80*time.Second)) || !summary.LastAt.Equal(midnight.Add(24*time.Hour)) || len(first.Trend) != 2 || first.Trend[0].Date != "2024-03-01" || first.Trend[0].TotalSeconds != 120 {
		t.Fatalf("summary=%+v trend=%+v", summary, first.Trend)
	}
	token := "&cursor=" + url.QueryEscape(*first.NextCursor)
	second := read(q+token, 200)
	if second.Summary != nil || len(second.Items) != 1 || second.Items[0].DurationSeconds != 40 {
		t.Fatal("wrong cursor page")
	}
	read("sort=oldest"+token, 400)
	read(q+"&from=2024-03-01"+token, 400)
	read("sort=duration&tz=UTC"+token, 400)
	for _, invalid := range []string{"sort=unknown", "tz=Unknown/Name", "from=2023-02-29", "from=2024-03-02&to=2024-03-01"} {
		read(invalid, 400)
	}
	only := read("from=2024-03-01&to=2024-03-01&sort=oldest", 200)
	if len(only.Items) != 2 || only.Summary.TotalSeconds != 120 || only.Items[0].DurationSeconds != 40 {
		t.Fatal("exclusive end day or wrong ordering")
	}
}
