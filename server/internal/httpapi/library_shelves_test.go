package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"iread/server/internal/store"
)

type readingStatsResponse struct {
	RecentReadingDates *[]string `json:"recentReadingDates"`
	RecentReadingDays  *[]struct {
		Date    string `json:"date"`
		Seconds int64  `json:"seconds"`
	} `json:"recentReadingDays"`
	ReadingDays     int64 `json:"readingDays"`
	TotalSeconds    int64 `json:"totalSeconds"`
	CurrentStreak   int   `json:"currentStreak"`
	LongestStreak   int   `json:"longestStreak"`
	FinishedBooks   int64 `json:"finishedBooks"`
	InProgressBooks int64 `json:"inProgressBooks"`
	ByDay           []struct {
		Date    string `json:"date"`
		Seconds int64  `json:"seconds"`
	} `json:"byDay"`
	ByBook []struct {
		BookID  string `json:"bookId"`
		Title   string `json:"title"`
		Seconds int64  `json:"seconds"`
	} `json:"byBook"`
	YearGoal *struct {
		Target   int64 `json:"target"`
		Finished int64 `json:"finished"`
		Percent  int   `json:"percent"`
	} `json:"yearGoal"`
	Range string `json:"range"`
	TZ    string `json:"tz"`
}

type shelvesResponse struct {
	System []struct {
		Key   string `json:"key"`
		Label string `json:"label"`
		Count int64  `json:"count"`
	} `json:"system"`
	Collections []collectionDTO `json:"collections"`
	Series      []struct {
		Name  string `json:"name"`
		Count int64  `json:"count"`
	} `json:"series"`
}

type collectionListResponse struct {
	Items []collectionDTO `json:"items"`
	Total int             `json:"total"`
}

func TestReadingSessionEndpointValidationAndStats(t *testing.T) {
	env := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	stored := env.upload("stats.epub", []byte("stats-bytes"))
	bookID := *stored.BookID

	// 未认证/无 CSRF 由 middleware 用例覆盖；这里验证内容校验。
	base := time.Date(2026, 11, 10, 9, 0, 0, 0, time.UTC)
	valid := fmt.Sprintf(`{"bookId":%q,"profile":"web","startedAt":%q,"endedAt":%q,"durationSeconds":600,"pagesDelta":8}`,
		bookID, base.Format(time.RFC3339), base.Add(10*time.Minute).Format(time.RFC3339))

	recorder := env.request(http.MethodPost, "/api/v1/reading/sessions", []byte(valid), "application/json")
	if recorder.Code != http.StatusCreated {
		t.Fatalf("创建会话 status = %d，body=%s", recorder.Code, recorder.Body.String())
	}
	session := decodeLibraryData[readingSessionDTO](t, recorder)
	if session.BookID != bookID || session.Profile != "web" || session.DurationSeconds != 600 || session.PagesDelta != 8 {
		t.Fatalf("session = %+v", session)
	}

	cases := []struct {
		name   string
		body   string
		status int
		field  string
	}{
		{"未知书籍", strings.Replace(valid, bookID, strings.Repeat("9", 32), 1), http.StatusNotFound, ""},
		{"时长超限", strings.Replace(valid, `"durationSeconds":600`, `"durationSeconds":1801`, 1), http.StatusUnprocessableEntity, "durationSeconds"},
		{"时长负数", strings.Replace(valid, `"durationSeconds":600`, `"durationSeconds":-1`, 1), http.StatusUnprocessableEntity, "durationSeconds"},
		{"结束早于开始", strings.Replace(valid,
			base.Add(10*time.Minute).Format(time.RFC3339), base.Add(-time.Minute).Format(time.RFC3339), 1),
			http.StatusUnprocessableEntity, "endedAt"},
		{"非法 profile", strings.Replace(valid, `"profile":"web"`, `"profile":"tablet"`, 1), http.StatusUnprocessableEntity, "profile"},
		{"非法时间", strings.Replace(valid, base.Format(time.RFC3339), "昨天", 1), http.StatusUnprocessableEntity, "startedAt"},
		{"缺少字段", `{"bookId":"` + bookID + `"}`, http.StatusUnprocessableEntity, "profile"},
		{"未知字段", strings.Replace(valid, `}`, `,"extra":1}`, 1), http.StatusUnprocessableEntity, "extra"},
		{"非法 bookId", strings.Replace(valid, bookID, "bad-id", 1), http.StatusNotFound, ""},
	}
	for _, item := range cases {
		t.Run(item.name, func(t *testing.T) {
			recorder := env.request(http.MethodPost, "/api/v1/reading/sessions", []byte(item.body), "application/json")
			if recorder.Code != item.status {
				t.Fatalf("status = %d，期望 %d，body=%s", recorder.Code, item.status, recorder.Body.String())
			}
			if item.field != "" {
				envelope := decodeLibraryError(t, recorder)
				if field, _ := envelope.Error.Details["field"].(string); field != item.field {
					t.Fatalf("field = %q，期望 %q，body=%s", field, item.field, recorder.Body.String())
				}
			}
		})
	}

	// 再写两天，验证 stats 聚合字段名与形状。
	for _, offset := range []int{1, 2} {
		start := base.AddDate(0, 0, offset)
		body := fmt.Sprintf(`{"bookId":%q,"profile":"mobile","startedAt":%q,"endedAt":%q,"durationSeconds":300}`,
			bookID, start.Format(time.RFC3339), start.Add(5*time.Minute).Format(time.RFC3339))
		if recorder := env.request(http.MethodPost, "/api/v1/reading/sessions", []byte(body), "application/json"); recorder.Code != http.StatusCreated {
			t.Fatalf("追加会话 status = %d，body=%s", recorder.Code, recorder.Body.String())
		}
	}

	// 固定测试时钟为 2026-11-12（UTC），Asia/Shanghai 为 11-12 20:00。
	env.clock.mu.Lock()
	env.clock.now = time.Date(2026, 11, 12, 12, 0, 0, 0, time.UTC)
	env.clock.mu.Unlock()

	recorder = env.request(http.MethodGet, "/api/v1/reading/stats?range=week", nil, "")
	if recorder.Code != http.StatusOK {
		t.Fatalf("stats status = %d，body=%s", recorder.Code, recorder.Body.String())
	}
	stats := decodeLibraryData[readingStatsResponse](t, recorder)
	if stats.TotalSeconds != 1200 || stats.ReadingDays != 3 {
		t.Fatalf("stats total/days = %d/%d，期望 1200/3", stats.TotalSeconds, stats.ReadingDays)
	}
	if stats.CurrentStreak != 3 || stats.LongestStreak != 3 {
		t.Fatalf("streak = %d/%d，期望 3/3", stats.CurrentStreak, stats.LongestStreak)
	}
	if len(stats.ByDay) != 3 || stats.ByDay[0].Date != "2026-11-10" {
		t.Fatalf("byDay = %+v", stats.ByDay)
	}
	if len(stats.ByBook) != 1 || stats.ByBook[0].Seconds != 1200 || stats.ByBook[0].Title == "" {
		t.Fatalf("byBook = %+v", stats.ByBook)
	}
	if stats.YearGoal != nil {
		t.Fatalf("未设置目标时 yearGoal = %+v，期望 null", stats.YearGoal)
	}
	if stats.Range != "week" || stats.TZ != "Asia/Shanghai" {
		t.Fatalf("range/tz = %q/%q", stats.Range, stats.TZ)
	}
	// 未来日期不在 week 区间内但属于连续天数统计来源；这里只断言返回数组非空语义一致。
	for _, badRange := range []string{"day", "quarter"} {
		recorder := env.request(http.MethodGet, "/api/v1/reading/stats?range="+badRange, nil, "")
		if recorder.Code != http.StatusBadRequest {
			t.Fatalf("range=%s status = %d", badRange, recorder.Code)
		}
	}
	if recorder := env.request(http.MethodGet, "/api/v1/reading/stats?tz=Not/AZone", nil, ""); recorder.Code != http.StatusBadRequest {
		t.Fatalf("非法 tz status = %d", recorder.Code)
	}
	if recorder := env.request(http.MethodGet, "/api/v1/reading/stats?foo=1", nil, ""); recorder.Code != http.StatusBadRequest {
		t.Fatalf("未知参数 status = %d", recorder.Code)
	}
	if recorder := env.request(http.MethodPost, "/api/v1/reading/sessions", []byte(valid), "text/plain"); recorder.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("非 JSON status = %d", recorder.Code)
	}
	// 0 秒会话可保存但不计入阅读天数/时长/连续天数。
	zeroStart := base.AddDate(0, 0, 5)
	zeroBody := fmt.Sprintf(`{"bookId":%q,"profile":"web","startedAt":%q,"endedAt":%q,"durationSeconds":0}`,
		bookID, zeroStart.Format(time.RFC3339), zeroStart.Add(time.Minute).Format(time.RFC3339))
	if recorder := env.request(http.MethodPost, "/api/v1/reading/sessions", []byte(zeroBody), "application/json"); recorder.Code != http.StatusCreated {
		t.Fatalf("0 秒会话 status = %d，body=%s", recorder.Code, recorder.Body.String())
	}
	stats = decodeLibraryData[readingStatsResponse](t, env.request(http.MethodGet, "/api/v1/reading/stats?range=month", nil, ""))
	if stats.ReadingDays != 3 || stats.TotalSeconds != 1200 || stats.CurrentStreak != 3 {
		t.Fatalf("0 秒会话影响统计: %+v", stats)
	}
}

func TestReadingGoalEndpointAndYearGoalWidget(t *testing.T) {
	env := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	location, err := time.LoadLocation(defaultReadingTimezone)
	if err != nil {
		t.Fatal(err)
	}
	env.clock.mu.Lock()
	env.clock.now = time.Now()
	env.clock.mu.Unlock()
	year := env.clock.Now().In(location).Year()

	recorder := env.request(http.MethodGet, "/api/v1/reading/goals", nil, "")
	if recorder.Code != http.StatusOK {
		t.Fatalf("GET goals status = %d，body=%s", recorder.Code, recorder.Body.String())
	}
	if data := decodeLibraryData[any](t, recorder); data != nil {
		t.Fatalf("未设置目标 data = %v，期望 null", data)
	}

	setGoal := func(year int) {
		t.Helper()
		recorder := env.request(http.MethodPut, "/api/v1/reading/goals",
			[]byte(fmt.Sprintf(`{"year":%d,"targetBooks":10}`, year)), "application/json")
		if recorder.Code != http.StatusOK {
			t.Fatalf("PUT goals status = %d，body=%s", recorder.Code, recorder.Body.String())
		}
		goal := decodeLibraryData[readingGoalDTO](t, recorder)
		if goal.Year != year || goal.TargetBooks != 10 || goal.UpdatedAt == "" {
			t.Fatalf("goal = %+v", goal)
		}
	}
	setGoal(year)
	// 统计的 yearGoal 使用已完成书籍数与目标数；没有进度时为 0%。
	stats := decodeLibraryData[readingStatsResponse](t, env.request(http.MethodGet, "/api/v1/reading/stats?range=year", nil, ""))
	if stats.YearGoal == nil || stats.YearGoal.Target != 10 || stats.YearGoal.Finished != 0 || stats.YearGoal.Percent != 0 {
		t.Fatalf("yearGoal = %+v", stats.YearGoal)
	}
	// 完成一本书且进度时间落在当年：percent 四舍五入为 10。
	stored := env.upload("finished.epub", []byte("finished-bytes"))
	progress := env.putBookProgress(*stored.BookID, 0, 100, "epub-cfi", `{"spineIndex":1}`)
	// Store 以真实时间写入完成事件。即使设置目标后恰好跨年，也按实际完成年度查询。
	env.clock.mu.Lock()
	env.clock.now = progress.UpdatedAt
	env.clock.mu.Unlock()
	if finishedYear := progress.UpdatedAt.In(location).Year(); finishedYear != year {
		setGoal(finishedYear)
	}
	stats = decodeLibraryData[readingStatsResponse](t, env.request(http.MethodGet, "/api/v1/reading/stats?range=year", nil, ""))
	if stats.YearGoal == nil || stats.YearGoal.Finished != 1 || stats.YearGoal.Percent != 10 {
		t.Fatalf("完成后 yearGoal = %+v", stats.YearGoal)
	}
	if stats.FinishedBooks != 1 {
		t.Fatalf("finishedBooks = %d，期望 1", stats.FinishedBooks)
	}
	for _, body := range []string{
		fmt.Sprintf(`{"year":%d,"targetBooks":-1}`, year),
		`{"year":1969,"targetBooks":10}`,
		`{"targetBooks":10}`,
		fmt.Sprintf(`{"year":%d}`, year),
	} {
		if recorder := env.request(http.MethodPut, "/api/v1/reading/goals", []byte(body), "application/json"); recorder.Code != http.StatusUnprocessableEntity {
			t.Fatalf("body %s status = %d，期望 422", body, recorder.Code)
		}
	}
	if recorder := env.request(http.MethodGet, "/api/v1/reading/goals?year=abcd", nil, ""); recorder.Code != http.StatusBadRequest {
		t.Fatalf("非法 year status = %d", recorder.Code)
	}
}

func TestShelvesCollectionsAndBookFilters(t *testing.T) {
	env := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	first := env.upload("one.epub", []byte("first-bytes"))
	second := env.upload("two.epub", []byte("second-bytes"))
	firstID, secondID := *first.BookID, *second.BookID

	// 书架系统范围固定返回六项。
	recorder := env.request(http.MethodGet, "/api/v1/shelves", nil, "")
	if recorder.Code != http.StatusOK {
		t.Fatalf("shelves status = %d，body=%s", recorder.Code, recorder.Body.String())
	}
	shelves := decodeLibraryData[shelvesResponse](t, recorder)
	wantKeys := []string{"reading", "unread", "finished", "recent", "quick", "metadata_missing"}
	if len(shelves.System) != len(wantKeys) {
		t.Fatalf("system = %+v", shelves.System)
	}
	for index, key := range wantKeys {
		if shelves.System[index].Key != key || shelves.System[index].Label == "" {
			t.Fatalf("system[%d] = %+v", index, shelves.System[index])
		}
	}
	if shelves.System[1].Count != 2 {
		t.Fatalf("unread count = %d，期望 2", shelves.System[1].Count)
	}
	if len(shelves.Collections) != 0 || len(shelves.Series) != 0 {
		t.Fatalf("空书架 collections/series = %+v/%+v", shelves.Collections, shelves.Series)
	}

	// 创建收藏：201、trim、缺 name 422、未知字段 422。
	recorder = env.request(http.MethodPost, "/api/v1/collections",
		[]byte(`{"name":" 科幻 ","description":"太空","sortOrder":2}`), "application/json")
	if recorder.Code != http.StatusCreated {
		t.Fatalf("创建收藏 status = %d，body=%s", recorder.Code, recorder.Body.String())
	}
	collection := decodeLibraryData[collectionDTO](t, recorder)
	if collection.Name != "科幻" || collection.SortOrder != 2 || collection.BookCount != 0 {
		t.Fatalf("collection = %+v", collection)
	}
	if recorder := env.request(http.MethodPost, "/api/v1/collections", []byte(`{}`), "application/json"); recorder.Code != http.StatusUnprocessableEntity {
		t.Fatalf("缺 name status = %d", recorder.Code)
	}
	if recorder := env.request(http.MethodPost, "/api/v1/collections", []byte(`{"name":"x","extra":1}`), "application/json"); recorder.Code != http.StatusUnprocessableEntity {
		t.Fatalf("未知字段 status = %d", recorder.Code)
	}
	if recorder := env.request(http.MethodPost, "/api/v1/collections", []byte(`{"name":"`+strings.Repeat("名", 101)+`"}`), "application/json"); recorder.Code != http.StatusUnprocessableEntity {
		t.Fatalf("超长 name status = %d", recorder.Code)
	}

	// 批量 add/order，幂等重复 PUT。
	putBooks := fmt.Sprintf(`{"add":[%q,%q],"order":[%q,%q]}`, firstID, secondID, secondID, firstID)
	for attempt := 0; attempt < 2; attempt++ {
		recorder = env.request(http.MethodPut, "/api/v1/collections/"+collection.CollectionID+"/books",
			[]byte(putBooks), "application/json")
		if recorder.Code != http.StatusOK {
			t.Fatalf("PUT books status = %d，body=%s", recorder.Code, recorder.Body.String())
		}
		ids := decodeLibraryData[collectionBooksDTO](t, recorder)
		if strings.Join(ids.BookIDs, ",") != secondID+","+firstID {
			t.Fatalf("第 %d 次 order = %v", attempt+1, ids.BookIDs)
		}
	}
	// remove 幂等。
	recorder = env.request(http.MethodPut, "/api/v1/collections/"+collection.CollectionID+"/books",
		[]byte(fmt.Sprintf(`{"remove":[%q]}`, firstID)), "application/json")
	if recorder.Code != http.StatusOK {
		t.Fatalf("remove status = %d", recorder.Code)
	}
	if ids := decodeLibraryData[collectionBooksDTO](t, recorder); len(ids.BookIDs) != 1 || ids.BookIDs[0] != secondID {
		t.Fatalf("remove 后 = %v", ids.BookIDs)
	}
	// 未知书籍 404；未知收藏 404。
	if recorder := env.request(http.MethodPut, "/api/v1/collections/"+collection.CollectionID+"/books",
		[]byte(`{"add":["`+strings.Repeat("9", 32)+`"]}`), "application/json"); recorder.Code != http.StatusNotFound {
		t.Fatalf("未知书籍 status = %d", recorder.Code)
	}
	if recorder := env.request(http.MethodPut, "/api/v1/collections/"+strings.Repeat("9", 32)+"/books",
		[]byte(`{"add":["`+secondID+`"]}`), "application/json"); recorder.Code != http.StatusNotFound {
		t.Fatalf("未知收藏 status = %d", recorder.Code)
	}

	// books?collection 过滤与分页 meta。
	page := env.getList(t, "/api/v1/books?collection="+collection.CollectionID)
	requireBookIDs(t, page, secondID)
	if page.Meta.Total == nil || *page.Meta.Total != 1 {
		t.Fatalf("collection total = %v", page.Meta.Total)
	}
	// books?scope=unread 包含两本。
	page = env.getList(t, "/api/v1/books?scope=unread")
	if len(page.Data) != 2 {
		t.Fatalf("scope=unread = %v", bookIDs(page))
	}
	if recorder := env.request(http.MethodGet, "/api/v1/books?scope=unknown", nil, ""); recorder.Code != http.StatusBadRequest {
		t.Fatalf("未知 scope status = %d", recorder.Code)
	}
	if recorder := env.request(http.MethodGet, "/api/v1/books?collection=bad-id", nil, ""); recorder.Code != http.StatusNotFound {
		t.Fatalf("非法 collection status = %d", recorder.Code)
	}
	if recorder := env.request(http.MethodGet, "/api/v1/books?collection="+strings.Repeat("8", 32), nil, ""); recorder.Code != http.StatusNotFound {
		t.Fatalf("未知 collection status = %d", recorder.Code)
	}

	// 书籍侧收藏：GET 初始/替换幂等/PUT 后 GET。
	recorder = env.request(http.MethodGet, "/api/v1/books/"+secondID+"/collections", nil, "")
	if recorder.Code != http.StatusOK {
		t.Fatalf("GET book collections status = %d", recorder.Code)
	}
	if got := decodeLibraryData[bookCollectionsDTO](t, recorder); got.BookID != secondID || len(got.Collections) != 1 {
		t.Fatalf("book collections = %+v", got)
	}
	secondCollection, err := env.store.CreateCollection(context.Background(), store.CreateCollectionParams{
		CollectionID: strings.Repeat("a", 32), Name: "待读", Now: env.clock.Now(),
	})
	if err != nil {
		t.Fatal(err)
	}
	for attempt := 0; attempt < 2; attempt++ {
		recorder = env.request(http.MethodPut, "/api/v1/books/"+secondID+"/collections",
			[]byte(`{"collectionIds":["`+collection.CollectionID+`","`+secondCollection.CollectionID+`"]}`), "application/json")
		if recorder.Code != http.StatusOK {
			t.Fatalf("PUT book collections status = %d，body=%s", recorder.Code, recorder.Body.String())
		}
		if got := decodeLibraryData[bookCollectionsDTO](t, recorder); len(got.Collections) != 2 {
			t.Fatalf("第 %d 次 book collections = %+v", attempt+1, got)
		}
	}
	if recorder := env.request(http.MethodPut, "/api/v1/books/"+secondID+"/collections",
		[]byte(`{"collectionIds":["`+strings.Repeat("9", 32)+`"]}`), "application/json"); recorder.Code != http.StatusNotFound {
		t.Fatalf("未知收藏 status = %d", recorder.Code)
	}

	// PATCH 与 DELETE 收藏。
	recorder = env.request(http.MethodPatch, "/api/v1/collections/"+collection.CollectionID,
		[]byte(`{"name":"新科幻","sortOrder":1}`), "application/json")
	if recorder.Code != http.StatusOK {
		t.Fatalf("PATCH status = %d，body=%s", recorder.Code, recorder.Body.String())
	}
	if updated := decodeLibraryData[collectionDTO](t, recorder); updated.Name != "新科幻" || updated.SortOrder != 1 {
		t.Fatalf("PATCH = %+v", updated)
	}
	if recorder := env.request(http.MethodPatch, "/api/v1/collections/"+strings.Repeat("9", 32),
		[]byte(`{"name":"x"}`), "application/json"); recorder.Code != http.StatusNotFound {
		t.Fatalf("PATCH 未知收藏 status = %d", recorder.Code)
	}
	// 显式 null 清除可选文本；缺失字段保持原值。
	recorder = env.request(http.MethodPatch, "/api/v1/collections/"+collection.CollectionID,
		[]byte(`{"description":null}`), "application/json")
	if recorder.Code != http.StatusOK {
		t.Fatalf("PATCH 清空描述 status = %d，body=%s", recorder.Code, recorder.Body.String())
	}
	if cleared := decodeLibraryData[collectionDTO](t, recorder); cleared.Description != nil || cleared.Name != "新科幻" {
		t.Fatalf("清空描述后 = %+v", cleared)
	}
	if recorder := env.request(http.MethodPatch, "/api/v1/collections/"+collection.CollectionID,
		[]byte(`{"icon":123}`), "application/json"); recorder.Code != http.StatusUnprocessableEntity {
		t.Fatalf("PATCH icon 类型错误 status = %d", recorder.Code)
	}
	if recorder := env.request(http.MethodDelete, "/api/v1/collections/"+collection.CollectionID, nil, ""); recorder.Code != http.StatusNoContent {
		t.Fatalf("DELETE status = %d，body=%s", recorder.Code, recorder.Body.String())
	}
	if recorder := env.request(http.MethodDelete, "/api/v1/collections/"+collection.CollectionID, nil, ""); recorder.Code != http.StatusNotFound {
		t.Fatalf("重复 DELETE status = %d", recorder.Code)
	}

	// series 空库返回空数组而非 null；authors 来自上传校验器的测试作者。
	recorder = env.request(http.MethodGet, "/api/v1/series", nil, "")
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"items":[]`) {
		t.Fatalf("series status = %d，body=%s", recorder.Code, recorder.Body.String())
	}
	recorder = env.request(http.MethodGet, "/api/v1/authors", nil, "")
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"name":"HTTP 作者"`) {
		t.Fatalf("authors status = %d，body=%s", recorder.Code, recorder.Body.String())
	}
}

func TestLibraryAndShelvesAgreeOnReadingStateTransitions(t *testing.T) {
	env := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	reader, err := NewReaderDataHandlers(ReaderDataOptions{
		Store: env.store, RequireAuth: allowAllMiddleware, RequireCSRF: allowAllMiddleware,
	})
	if err != nil {
		t.Fatal(err)
	}
	reader.RegisterReaderDataRoutes(env.mux)

	unopened := *env.upload("a-unopened.pdf", []byte("never opened")).BookID
	bookID := *env.upload("b-progress.pdf", []byte("read state sample")).BookID
	base := "/api/v1/books/" + bookID
	detail := decodeLibraryData[bookDetailDTO](t, env.request(http.MethodGet, base, nil, ""))

	assertStates := func(unread, reading, finished []string) {
		t.Helper()
		states := map[string][]string{
			store.ScopeUnread: unread, store.ScopeReading: reading, store.ScopeFinished: finished,
		}
		shelves := readingData[shelvesResponse](t, env.request(http.MethodGet, "/api/v1/shelves", nil, ""), http.StatusOK)
		counts := make(map[string]int64, len(shelves.System))
		for _, shelf := range shelves.System {
			counts[shelf.Key] = shelf.Count
		}
		for state, ids := range states {
			count, found := counts[state]
			if !found || count != int64(len(ids)) {
				t.Fatalf("智能书架 %s count=%d present=%t want=%d", state, count, found, len(ids))
			}
			want := slices.Clone(ids)
			slices.Sort(want)
			for _, filter := range []string{"readingState", "scope"} {
				page := env.getList(t, "/api/v1/books?"+filter+"="+state)
				got := bookIDs(page)
				slices.Sort(got)
				if !slices.Equal(got, want) || page.Meta.Total == nil || *page.Meta.Total != count {
					t.Fatalf("%s=%s IDs=%v, 期望 %v，与书架 count=%d 不一致", filter, state, got, want, count)
				}
			}
		}
		stats := readingData[readingStatsResponse](t, env.request(http.MethodGet, "/api/v1/reading/stats", nil, ""), http.StatusOK)
		if stats.InProgressBooks != int64(len(reading)) || stats.FinishedBooks != int64(len(finished)) {
			t.Fatalf("阅读统计 = %+v", stats)
		}
	}
	saveProgress := func(revision, mutation string, percent int, restart bool) {
		t.Helper()
		body := fmt.Appendf(nil, `{"schemaVersion":1,"fileVersion":%q,"format":"pdf","baseRevision":%q,"clientMutationId":%q,
			"locatorType":"pdf-page","locatorPayload":{"locatorVersion":1,"page":1,"pageOffset":0},"progressPercent":%d,"restart":%t}`,
			detail.FileVersion, revision, mutation, percent, restart)
		readingData[any](t, env.request(http.MethodPut, base+"/progress", body, "application/json"), http.StatusOK)
	}
	mark := func(finished bool) {
		t.Helper()
		body := fmt.Appendf(nil, `{"manualFinished":%t}`, finished)
		readingData[store.BookCompletion](t, env.request(http.MethodPut, base+"/completion", body, "application/json"), http.StatusOK)
	}

	assertStates([]string{unopened, bookID}, nil, nil)
	saveProgress("0", "normal-zero", 0, false)
	assertStates([]string{unopened, bookID}, nil, nil)
	mark(true)
	assertStates([]string{unopened}, nil, []string{bookID})
	mark(false)
	assertStates([]string{unopened, bookID}, nil, nil)
	saveProgress("1", "advance", 37, false)
	assertStates([]string{unopened}, []string{bookID}, nil)
	saveProgress("2", "restart-zero", 0, true)
	assertStates([]string{unopened}, []string{bookID}, nil)
}

func TestShelfRoutesRequireAuthAndCSRF(t *testing.T) {
	env := newLibraryHTTPEnv(t, readableTestValidator(), denyAuthMiddleware, allowAllMiddleware)
	for _, target := range []string{"/api/v1/shelves", "/api/v1/reading/stats", "/api/v1/reading/goals", "/api/v1/collections", "/api/v1/series"} {
		if recorder := env.request(http.MethodGet, target, nil, ""); recorder.Code != http.StatusUnauthorized {
			t.Fatalf("%s status = %d，期望 401", target, recorder.Code)
		}
	}
	csrfEnv := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, denyCSRFMiddleware)
	postTargets := []string{"/api/v1/reading/sessions", "/api/v1/collections"}
	for _, target := range postTargets {
		recorder := csrfEnv.request(http.MethodPost, target, []byte(`{}`), "application/json")
		if recorder.Code != http.StatusForbidden {
			t.Fatalf("%s 无 CSRF status = %d，期望 403", target, recorder.Code)
		}
	}
	if recorder := csrfEnv.request(http.MethodPut, "/api/v1/reading/goals",
		[]byte(`{"year":2026,"targetBooks":1}`), "application/json"); recorder.Code != http.StatusForbidden {
		t.Fatalf("goals 无 CSRF status = %d，期望 403", recorder.Code)
	}
	if recorder := csrfEnv.request(http.MethodPost, "/api/v1/reading/goals", []byte(`{}`), "application/json"); recorder.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST goals status = %d，期望 405", recorder.Code)
	}
}

func TestBooksCursorRejectsChangedScopeFilters(t *testing.T) {
	env := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	env.upload("one.epub", []byte("first-bytes"))
	page := env.getList(t, "/api/v1/books?scope=unread&limit=1")
	if page.Meta.NextCursor == nil {
		// 只有 1 本时没有下一页；补一本再检查。
		env.upload("two.epub", []byte("second-bytes"))
		page = env.getList(t, "/api/v1/books?scope=unread&limit=1")
	}
	if page.Meta.NextCursor == nil {
		t.Fatal("缺少 nextCursor")
	}
	cursor := *page.Meta.NextCursor
	recorder := env.request(http.MethodGet, "/api/v1/books?scope=reading&limit=1&cursor="+cursor, nil, "")
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("scope 变化后 cursor status = %d，期望 400", recorder.Code)
	}
	recorder = env.request(http.MethodGet, "/api/v1/books?scope=unread&limit=1&cursor="+cursor, nil, "")
	if recorder.Code != http.StatusOK {
		t.Fatalf("同一筛选 cursor status = %d，body=%s", recorder.Code, recorder.Body.String())
	}
}

func TestBookDetailIncludesSeriesMetadata(t *testing.T) {
	env := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	stored := env.upload("series.epub", []byte("series-bytes"))
	task, ok, err := env.store.ClaimNextTask(context.Background(), time.Minute)
	if err != nil || !ok {
		t.Fatalf("ClaimNextTask() = %v, %v", ok, err)
	}
	title := "系列书"
	series := "银河帝国"
	seriesIndex := 2.0
	if _, err := env.store.FinalizeBookIndexTask(context.Background(), task.ID, store.BookIndexData{
		Title: &title, Authors: []string{"阿西莫夫"}, Series: &series,
		SeriesIndex: &seriesIndex, ExtractionStatus: "ok",
	}); err != nil {
		t.Fatalf("FinalizeBookIndexTask() error = %v", err)
	}
	recorder := env.request(http.MethodGet, "/api/v1/books/"+*stored.BookID, nil, "")
	if recorder.Code != http.StatusOK {
		t.Fatalf("详情 status = %d", recorder.Code)
	}
	var envelope struct {
		Data struct {
			Metadata struct {
				Series      *string  `json:"series"`
				SeriesIndex *float64 `json:"seriesIndex"`
			} `json:"metadata"`
		} `json:"data"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	if envelope.Data.Metadata.Series == nil || *envelope.Data.Metadata.Series != "银河帝国" ||
		envelope.Data.Metadata.SeriesIndex == nil || *envelope.Data.Metadata.SeriesIndex != 2 {
		t.Fatalf("metadata = %+v", envelope.Data.Metadata)
	}

	recorder = env.request(http.MethodGet, "/api/v1/series", nil, "")
	if recorder.Code != http.StatusOK {
		t.Fatalf("series status = %d", recorder.Code)
	}
	var seriesEnvelope struct {
		Data struct {
			Items []struct {
				Name  string `json:"name"`
				Count int64  `json:"count"`
			} `json:"items"`
			Total int `json:"total"`
		} `json:"data"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &seriesEnvelope); err != nil {
		t.Fatal(err)
	}
	if seriesEnvelope.Data.Total != 1 || seriesEnvelope.Data.Items[0].Name != "银河帝国" ||
		seriesEnvelope.Data.Items[0].Count != 1 {
		t.Fatalf("series = %+v", seriesEnvelope.Data)
	}
	page := env.getList(t, "/api/v1/books?series="+series)
	requireBookIDs(t, page, *stored.BookID)
}

func TestReadingStatsRecentReadingDates(t *testing.T) {
	env := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	book := env.upload("calendar.epub", []byte("calendar"))
	env.clock.mu.Lock()
	env.clock.now = time.Date(2025, 2, 27, 12, 0, 0, 0, time.UTC)
	env.clock.mu.Unlock()
	stats := func(query string) readingStatsDTO {
		rec := env.request(http.MethodGet, "/api/v1/reading/stats?range="+query, nil, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("stats %s: %d", query, rec.Code)
		}
		return decodeLibraryData[readingStatsDTO](t, rec)
	}
	if dates := stats("year").RecentReadingDates; dates == nil || len(*dates) != 0 {
		t.Fatalf("empty dates = %v", dates)
	}
	if days := stats("year").RecentReadingDays; days == nil || len(*days) != 0 {
		t.Fatalf("empty days = %v", days)
	}
	for _, item := range []struct {
		date    string
		seconds int
	}{
		{"2025-02-27T11:00:00Z", 60},
		{"2024-02-28T15:00:00Z", 60},
		{"2024-02-28T16:00:00Z", 60},
		{"2024-02-29T01:00:00Z", 60},
		{"2024-12-31T16:00:00Z", 60},
		{"2025-02-26T12:00:00Z", 0},
	} {
		start, err := time.Parse(time.RFC3339, item.date)
		if err != nil {
			t.Fatal(err)
		}
		body := fmt.Sprintf(`{"bookId":%q,"profile":"web","startedAt":%q,"endedAt":%q,"durationSeconds":%d}`, *book.BookID, item.date, start.Add(time.Minute).Format(time.RFC3339), item.seconds)
		if rec := env.request(http.MethodPost, "/api/v1/reading/sessions", []byte(body), "application/json"); rec.Code != http.StatusCreated {
			t.Fatalf("session %s: %d", item.date, rec.Code)
		}
	}
	year := stats("year")
	if year.RecentReadingDates == nil || !slices.Equal(*year.RecentReadingDates, []string{"2024-02-29", "2025-01-01", "2025-02-27"}) || year.ReadingDays != 2 || year.TotalSeconds != 120 || len(year.ByDay) != 2 || year.CurrentStreak != 1 || year.LongestStreak != 2 {
		t.Fatalf("year: %+v", year)
	}
	if year.RecentReadingDays == nil || len(*year.RecentReadingDays) != 3 ||
		(*year.RecentReadingDays)[0].Date != "2024-02-29" || (*year.RecentReadingDays)[0].Seconds != 120 ||
		(*year.RecentReadingDays)[1].Date != "2025-01-01" || (*year.RecentReadingDays)[1].Seconds != 60 ||
		(*year.RecentReadingDays)[2].Date != "2025-02-27" || (*year.RecentReadingDays)[2].Seconds != 60 {
		t.Fatalf("recentReadingDays = %+v", year.RecentReadingDays)
	}
	utc := stats("year&tz=UTC")
	if utc.RecentReadingDates == nil || !slices.Equal(*utc.RecentReadingDates, []string{"2024-02-29", "2024-12-31", "2025-02-27"}) || utc.ReadingDays != 1 {
		t.Fatalf("UTC: %+v", utc)
	}
	if utc.RecentReadingDays == nil || len(*utc.RecentReadingDays) != 3 ||
		(*utc.RecentReadingDays)[0].Date != "2024-02-29" || (*utc.RecentReadingDays)[0].Seconds != 60 ||
		(*utc.RecentReadingDays)[1].Date != "2024-12-31" || (*utc.RecentReadingDays)[1].Seconds != 60 ||
		(*utc.RecentReadingDays)[2].Date != "2025-02-27" || (*utc.RecentReadingDays)[2].Seconds != 60 {
		t.Fatalf("UTC recentReadingDays = %+v", utc.RecentReadingDays)
	}
	for _, r := range []string{"week", "month"} {
		rec := env.request(http.MethodGet, "/api/v1/reading/stats?range="+r, nil, "")
		if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), "recentReadingDates") ||
			strings.Contains(rec.Body.String(), "recentReadingDays") {
			t.Errorf("unexpected calendar field on %s", r)
		}
	}
}
