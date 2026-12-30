package httpapi

import (
	"fmt"
	"net/url"
	"strings"
	"testing"
	"time"

	"iread/server/internal/store"
)

func TestReadingSessionRunLog(t *testing.T) {
	env := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	book := *env.upload("read.epub", []byte("run reading")).BookID
	base := time.Date(2026, 11, 30, 15, 39, 0, 0, time.UTC)
	env.clock.mu.Lock()
	env.clock.now = base.Add(2 * time.Hour)
	env.clock.mu.Unlock()
	post := func(offset, seconds int, extra string, status int) readingSessionDTO {
		t.Helper()
		start := base.Add(time.Duration(offset) * time.Second)
		data := fmt.Appendf(nil, `{"bookId":%q,"profile":"mobile","startedAt":%q,"endedAt":%q,"durationSeconds":%d,"pagesDelta":1%s}`, book, start.Format(time.RFC3339), start.Add(time.Duration(seconds)*time.Second).Format(time.RFC3339), seconds, extra)
		return readingData[readingSessionDTO](t, env.request("POST", "/api/v1/reading/sessions", data, "application/json"), status)
	}
	for _, invalid := range []string{`"runId":""`, `"runId":"bad/id"`, `"runId":"` + strings.Repeat("a", 65) + `"`, `"startPage":0`, `"endPage":2147483648`} {
		post(0, 60, ","+invalid, 422)
	}
	// 跨月、逆向翻页，先补报末段，再补报首段，重复发送末段。
	const last = `,"runId":"same_run-1","startPage":14,"endPage":3`
	end := post(1200, 1200, last, 201)
	start := post(0, 1200, `,"runId":"same_run-1","startPage":31,"endPage":14`, 201)
	if repeat := post(1200, 1200, last, 201); repeat.SessionID != end.SessionID {
		t.Fatal("retry generated another session")
	}
	next := post(2400, 15, `,"runId":"reopened","startPage":3,"endPage":null`, 201)
	type response struct {
		Items      []readingSessionDTO
		Summary    *store.LogSummary
		NextCursor *string
		Trend      []store.LogDay
	}
	read := func(q string, status int) response {
		t.Helper()
		return readingData[response](t, env.request("GET", "/api/v1/books/"+book+"/reading-log?"+q, nil, ""), status)
	}
	const q = "from=2026-12-01&to=2026-12-01&sort=duration&limit=1"
	first := read(q, 200)
	if len(first.Items) != 1 || first.Summary == nil || first.Summary.TotalSeconds != 2415 || first.Summary.TotalSessions != 2 || len(first.Trend) != 1 || first.Trend[0].Date != "2026-12-01" || first.NextCursor == nil {
		t.Fatalf("summary: %+v", first)
	}
	item := first.Items[0]
	if item.RunID == nil || *item.RunID != "same_run-1" || item.SessionID != start.SessionID || item.StartedAt != start.StartedAt || item.EndedAt != end.EndedAt || item.DurationSeconds != 2400 || item.PagesDelta != 2 || item.StartPage == nil || *item.StartPage != 31 || item.EndPage == nil || *item.EndPage != 3 {
		t.Fatalf("boundaries: %+v", item)
	}
	cursor := url.QueryEscape(*first.NextCursor)
	second := read(q+"&cursor="+cursor, 200)
	if len(second.Items) != 1 || second.NextCursor != nil || second.Items[0].SessionID != next.SessionID || second.Items[0].EndPage != nil {
		t.Fatalf("reopened: %+v", second)
	}
	read("sort=oldest&cursor="+cursor, 400)
	if len(read("to=2026-11-30", 200).Items) != 0 || len(read("to=2026-11-30&tz=UTC", 200).Items) != 2 {
		t.Fatal("ended-day filter")
	}
	// 首页仍按原始片段统计，不将跨月阅读搬入结束月份。
	stats := readingData[readingStatsResponse](t, env.request("GET", "/api/v1/reading/stats?range=month", nil, ""), 200)
	if stats.TotalSeconds != 15 {
		t.Fatalf("current month statistics: %+v", stats)
	}
}
