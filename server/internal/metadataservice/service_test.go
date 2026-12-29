package metadataservice

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"iread/server/internal/store"
)

type testEnv struct {
	t        *testing.T
	root     string
	booksDir string
	cacheDir string
	store    *store.Store
	db       *sql.DB
	service  *Service
	clock    time.Time
}

func newTestEnv(t *testing.T, providers []string, client *http.Client) *testEnv {
	t.Helper()
	root := t.TempDir()
	booksDir := filepath.Join(root, "books")
	cacheDir := filepath.Join(root, "cache")
	dbDir := filepath.Join(root, "db")
	for _, dir := range []string{booksDir, cacheDir, dbDir} {
		if err := os.MkdirAll(dir, 0o750); err != nil {
			t.Fatal(err)
		}
	}
	database, err := store.Open(context.Background(), filepath.Join(dbDir, "iread.db"))
	if err != nil {
		t.Fatal(err)
	}
	raw, err := sql.Open("sqlite", filepath.Join(dbDir, "iread.db"))
	if err != nil {
		t.Fatal(err)
	}
	raw.SetMaxOpenConns(1)
	clock := time.Date(2026, 11, 16, 12, 0, 0, 0, time.UTC)
	service, err := NewService(Config{
		Store:      database,
		CacheDir:   cacheDir,
		Logger:     slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelError})),
		Providers:  providers,
		Auto:       true,
		HTTPClient: client,
	})
	if err != nil {
		_ = database.Close()
		t.Fatal(err)
	}
	env := &testEnv{
		t: t, root: root, booksDir: booksDir, cacheDir: cacheDir,
		store: database, db: raw, service: service, clock: clock,
	}
	t.Cleanup(func() {
		_ = raw.Close()
		_ = database.Close()
	})
	return env
}

// insertBook 直接登记一本已索引书籍及其元数据。
func (e *testEnv) insertBook(displayTitle, metadataTitle, identifier string, authors []string) string {
	e.t.Helper()
	bookID := "0123456789abcdef0123456789abcdef"
	now := e.clock.UTC().Format(time.RFC3339Nano)
	if _, err := e.db.Exec(`
		INSERT INTO books (id, display_title, format, status, index_version, created_at, updated_at)
		VALUES (?, ?, 'epub', 'ready', 1, ?, ?)`,
		bookID, displayTitle, now, now); err != nil {
		e.t.Fatal(err)
	}
	if _, err := e.db.Exec(`
		INSERT INTO book_files (book_id, original_file_name, extension, media_type, sha256, byte_size, storage_rel_path, created_at)
		VALUES (?, ?, 'epub', 'application/epub+zip', ?, 100, ?, ?)`,
		bookID, displayTitle+".epub", strings.Repeat("a", 64), bookID+"/file.epub", now); err != nil {
		e.t.Fatal(err)
	}
	authorsJSON, _ := json.Marshal(authors)
	if _, err := e.db.Exec(`
		INSERT INTO book_metadata (book_id, title, identifier, authors_json, index_version, extraction_status, updated_at)
		VALUES (?, ?, ?, ?, 1, 'ok', ?)`,
		bookID, nullableText(metadataTitle), nullableText(identifier), string(authorsJSON), now); err != nil {
		e.t.Fatal(err)
	}
	return bookID
}

func nullableText(value string) any {
	if value == "" {
		return nil
	}
	return value
}

func TestRefreshFillsOnlyMissingFields(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{
			"results": []any{map[string]any{
				"title":       "远端标题（不应覆盖）",
				"subtitle":    "远端副标题",
				"authors":     []string{"远端作者"},
				"publisher":   "远端出版社",
				"publishedAt": "2020",
				"language":    "zh",
			}},
		})
	}))
	defer server.Close()
	env := newTestEnv(t, nil, server.Client())
	header, value := "", ""
	env.mustCreateProvider(t, "mock", server.URL, header, value, true)

	// 已有 title/作者，缺 subtitle/publisher/language。
	bookID := env.insertBook("本地显示名", "本地标题", "", []string{"本地作者"})
	result, apiErr := env.service.Refresh(context.Background(), bookID, false)
	if apiErr != nil {
		t.Fatalf("Refresh() = %+v", apiErr)
	}
	if !contains(result.Filled, "subtitle") || !contains(result.Filled, "publisher") || !contains(result.Filled, "language") {
		t.Fatalf("filled = %v", result.Filled)
	}
	if contains(result.Filled, "title") || contains(result.Filled, "authors") {
		t.Fatalf("不应覆盖已有字段: %v", result.Filled)
	}

	var title, subtitle, authorsJSON string
	var publisher, language sql.NullString
	var metadataSource sql.NullString
	if err := env.db.QueryRow(`
		SELECT title, subtitle, COALESCE(authors_json,'[]'), publisher, language, metadata_source
		FROM book_metadata WHERE book_id = ?`, bookID).
		Scan(&title, &subtitle, &authorsJSON, &publisher, &language, &metadataSource); err != nil {
		t.Fatal(err)
	}
	if title != "本地标题" || !strings.Contains(authorsJSON, "本地作者") {
		t.Fatalf("已有字段被覆盖: title=%q authors=%s", title, authorsJSON)
	}
	if subtitle != "远端副标题" || publisher.String != "远端出版社" || language.String != "zh" {
		t.Fatalf("缺失字段未补写: %q %q %q", subtitle, publisher.String, language.String)
	}
	if metadataSource.String != "mock" {
		t.Fatalf("metadata_source = %q", metadataSource.String)
	}
	// 显示书名是用户可见名称，默认不因抓取改变。
	var displayTitle string
	if err := env.db.QueryRow(`SELECT display_title FROM books WHERE id = ?`, bookID).Scan(&displayTitle); err != nil {
		t.Fatal(err)
	}
	if displayTitle != "本地显示名" {
		t.Fatalf("display_title 被覆盖: %q", displayTitle)
	}
}

func TestConcurrentRefreshReportsOnlyCommittedFieldsAndConsistentTitle(t *testing.T) {
	arrived := make(chan struct{}, 2)
	release := make(chan struct{})
	var callCount atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := "候选一"
		if callCount.Add(1) == 2 {
			name = "候选二"
		}
		arrived <- struct{}{}
		select {
		case <-release:
			_ = json.NewEncoder(w).Encode(map[string]any{"results": []map[string]string{{"title": name, "subtitle": "在线副标题"}}})
		case <-r.Context().Done():
		}
	}))
	defer upstream.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	env := newTestEnv(t, nil, upstream.Client())
	env.mustCreateProvider(t, "race", upstream.URL, "", "", true)
	bookID := env.insertBook("文件名", "", "", nil)
	type outcome struct {
		result RefreshResult
		err    *Error
	}
	outcomes := make(chan outcome, 2)
	for range 2 {
		go func() {
			result, apiErr := env.service.Refresh(ctx, bookID, false)
			outcomes <- outcome{result, apiErr}
		}()
	}
	for range 2 {
		select {
		case <-arrived:
		case <-ctx.Done():
			t.Fatal("并发刷新未进入提供方")
		}
	}
	if _, apiErr := env.service.UpdateManualMetadata(ctx, bookID, map[string]json.RawMessage{"subtitle": json.RawMessage(`"手动副标题"`)}); apiErr != nil {
		t.Fatal(apiErr)
	}
	close(release)
	titleReports, displayReports := 0, 0
	for range 2 {
		result := <-outcomes
		if result.err != nil || contains(result.result.Filled, "subtitle") {
			t.Fatalf("刷新误报手动副标题: %+v, %v", result.result, result.err)
		}
		if contains(result.result.Filled, "title") {
			titleReports++
		}
		if contains(result.result.Filled, "displayTitle") {
			displayReports++
		}
	}
	if titleReports != 1 || displayReports != 1 {
		t.Fatalf("补全计数 title=%d displayTitle=%d", titleReports, displayReports)
	}
	stored, err := env.store.GetMetadataSnapshot(ctx, bookID)
	if err != nil || stored.Title == nil || *stored.Title != stored.DisplayTitle ||
		stored.Subtitle == nil || *stored.Subtitle != "手动副标题" {
		t.Fatalf("元数据和显示名不一致: %+v, %v", stored, err)
	}
}

func TestRefreshUpdatesDisplayTitleOnlyWhenNotUserSet(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{
			"results": []any{map[string]any{"title": "正式书名"}},
		})
	}))
	defer server.Close()
	env := newTestEnv(t, nil, server.Client())
	env.mustCreateProvider(t, "mock", server.URL, "", "", true)
	bookID := env.insertBook("文件名 fallback", "", "", nil)

	if _, apiErr := env.service.Refresh(context.Background(), bookID, false); apiErr != nil {
		t.Fatalf("Refresh() = %+v", apiErr)
	}
	var displayTitle string
	if err := env.db.QueryRow(`SELECT display_title FROM books WHERE id = ?`, bookID).Scan(&displayTitle); err != nil {
		t.Fatal(err)
	}
	if displayTitle != "正式书名" {
		t.Fatalf("未改名书籍应升级显示书名，得到 %q", displayTitle)
	}

	// 模拟用户手动改名；后续抓取不得覆盖。
	if _, err := env.db.Exec(`UPDATE books SET display_title = '用户书名', display_title_user_set = 1 WHERE id = ?`, bookID); err != nil {
		t.Fatal(err)
	}
	if _, apiErr := env.service.Refresh(context.Background(), bookID, false); apiErr != nil {
		t.Fatalf("Refresh() = %+v", apiErr)
	}
	if err := env.db.QueryRow(`SELECT display_title FROM books WHERE id = ?`, bookID).Scan(&displayTitle); err != nil {
		t.Fatal(err)
	}
	if displayTitle != "用户书名" {
		t.Fatalf("用户改名被覆盖: %q", displayTitle)
	}
}

func TestSearchUsesCacheAndAvoidsSecondRequest(t *testing.T) {
	var hits int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt64(&hits, 1)
		json.NewEncoder(w).Encode(map[string]any{
			"results": []any{map[string]any{"title": "Cached Book"}},
		})
	}))
	defer server.Close()
	env := newTestEnv(t, nil, server.Client())
	env.mustCreateProvider(t, "cached", server.URL, "", "", true)
	bookID := env.insertBook("Cached Book", "", "", nil)

	for attempt := 0; attempt < 2; attempt++ {
		candidates, apiErr := env.service.SearchCandidates(context.Background(), bookID, "")
		if apiErr != nil {
			t.Fatalf("SearchCandidates() = %+v", apiErr)
		}
		if len(candidates) != 1 {
			t.Fatalf("候选 = %+v", candidates)
		}
	}
	if got := atomic.LoadInt64(&hits); got != 1 {
		t.Fatalf("第二次检索应命中缓存，上游调用次数 = %d", got)
	}
	// 缓存内容只保存候选 JSON，不含认证值。
	var responseJSON string
	if err := env.db.QueryRow(`SELECT response_json FROM metadata_cache LIMIT 1`).Scan(&responseJSON); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(responseJSON, "Cached Book") || strings.Contains(responseJSON, "Bearer") {
		t.Fatalf("缓存内容异常: %s", responseJSON)
	}
}

func TestApplyWritesOnlySelectedFields(t *testing.T) {
	env := newTestEnv(t, nil, nil)
	bookID := env.insertBook("Display", "", "", nil)
	title := "选中标题"
	publisher := "选中出版社"
	result, apiErr := env.service.Apply(context.Background(), bookID, ApplySelection{
		Source:    "manual",
		Title:     &title,
		Publisher: &publisher,
		// 未选择的字段（subtitle/language/cover）不得写入。
	})
	if apiErr != nil {
		t.Fatalf("Apply() = %+v", apiErr)
	}
	if !contains(result.Filled, "title") || !contains(result.Filled, "publisher") {
		t.Fatalf("filled = %v", result.Filled)
	}
	var subtitle, language sql.NullString
	var gotTitle, gotPublisher sql.NullString
	if err := env.db.QueryRow(`SELECT title, publisher, subtitle, language FROM book_metadata WHERE book_id = ?`, bookID).
		Scan(&gotTitle, &gotPublisher, &subtitle, &language); err != nil {
		t.Fatal(err)
	}
	if gotTitle.String != title || gotPublisher.String != publisher {
		t.Fatalf("apply 未写入选中字段: %q %q", gotTitle.String, gotPublisher.String)
	}
	if subtitle.Valid || language.Valid {
		t.Fatalf("未选择字段不应写入: subtitle=%v language=%v", subtitle, language)
	}
}

func TestRefreshAppliesCoverAndKeepsSource(t *testing.T) {
	imageData := makePNG(t, 800, 1200)
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/search":
			json.NewEncoder(w).Encode(map[string]any{
				"results": []any{map[string]any{
					"title":    "With Cover",
					"coverUrl": server.URL + "/cover.png",
				}},
			})
		case "/cover.png":
			w.Header().Set("Content-Type", "image/png")
			w.Write(imageData)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	env := newTestEnv(t, nil, server.Client())
	env.mustCreateProvider(t, "covermock", server.URL, "", "", true)
	bookID := env.insertBook("With Cover", "", "", nil)

	result, apiErr := env.service.Refresh(context.Background(), bookID, true)
	if apiErr != nil {
		t.Fatalf("Refresh() = %+v", apiErr)
	}
	if !result.CoverFilled {
		t.Fatalf("cover 未写入: %+v", result)
	}
	for _, variant := range []string{"grid", "detail"} {
		data, err := env.service.store.ExternalCover(t.Context(), bookID, "cover:1", variant)
		if err != nil || !bytes.HasPrefix(data, []byte{255, 216}) {
			t.Fatalf("缺少 %s 封面: %v", variant, err)
		}
	}
	var coverSource sql.NullString
	var coverID sql.NullString
	if err := env.db.QueryRow(`SELECT cover_resource_id, cover_source FROM book_metadata WHERE book_id = ?`, bookID).
		Scan(&coverID, &coverSource); err != nil {
		t.Fatal(err)
	}
	if coverID.String != "cover:1" || coverSource.String != "covermock" {
		t.Fatalf("封面引用 = %q source=%q", coverID.String, coverSource.String)
	}
}

func TestApplyReplaceCoverOffersCandidateAndReplacesExisting(t *testing.T) {
	imageData := makePNG(t, 800, 1200)
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/search":
			json.NewEncoder(w).Encode(map[string]any{
				"results": []any{map[string]any{
					"title":    "Replacement Cover",
					"coverUrl": server.URL + "/cover.png",
				}},
			})
		case "/cover.png":
			w.Header().Set("Content-Type", "image/png")
			w.Write(imageData)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	env := newTestEnv(t, nil, server.Client())
	env.mustCreateProvider(t, "covermock", server.URL, "", "", true)
	bookID := env.insertBook("Replacement Cover", "", "", nil)
	if _, err := env.db.Exec(`UPDATE book_metadata SET cover_resource_id = 'cover:1', cover_source = 'old' WHERE book_id = ?`, bookID); err != nil {
		t.Fatal(err)
	}

	refresh, apiErr := env.service.Refresh(context.Background(), bookID, true)
	if apiErr != nil {
		t.Fatalf("Refresh() = %+v", apiErr)
	}
	if refresh.CoverFilled {
		t.Fatalf("已有封面不得自动替换: %+v", refresh)
	}
	if refresh.CoverCandidate == nil || refresh.CoverCandidate.URL == "" {
		t.Fatalf("应返回候选封面供确认: %+v", refresh)
	}
	var coverID string
	if err := env.db.QueryRow(`SELECT cover_resource_id FROM book_metadata WHERE book_id = ?`, bookID).Scan(&coverID); err != nil {
		t.Fatal(err)
	}
	if coverID != "cover:1" {
		t.Fatalf("刷新后封面引用 = %q，期望保持 cover:1", coverID)
	}

	// 未显式确认时，即使带 coverUrl 也不能替换。
	skipped, apiErr := env.service.Apply(context.Background(), bookID, ApplySelection{
		Source: refresh.CoverCandidate.Source, CoverURL: refresh.CoverCandidate.URL,
	})
	if apiErr != nil {
		t.Fatalf("Apply(skip) = %+v", apiErr)
	}
	if skipped.CoverFilled {
		t.Fatalf("缺少 replaceCover 时不得替换封面: %+v", skipped)
	}

	applied, apiErr := env.service.Apply(context.Background(), bookID, ApplySelection{
		Source: refresh.CoverCandidate.Source, CoverURL: refresh.CoverCandidate.URL, ReplaceCover: true,
	})
	if apiErr != nil {
		t.Fatalf("Apply(replace) = %+v", apiErr)
	}
	if !applied.CoverFilled {
		t.Fatalf("显式确认后应替换封面: %+v", applied)
	}
	var replacedID, source string
	if err := env.db.QueryRow(`SELECT cover_resource_id, cover_source FROM book_metadata WHERE book_id = ?`, bookID).
		Scan(&replacedID, &source); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(replacedID, "cover:1:") || source != "covermock" {
		t.Fatalf("替换后封面引用 = %q source=%q", replacedID, source)
	}
	for _, variant := range []string{"grid", "detail"} {
		data, err := env.service.store.ExternalCover(t.Context(), bookID, replacedID, variant)
		if err != nil || !bytes.HasPrefix(data, []byte{255, 216}) {
			t.Fatalf("缺少替换后的 %s 封面: %v", variant, err)
		}
	}
}

func TestRefreshWithoutNetworkKeepsLocalMetadata(t *testing.T) {
	// 指向一个已关闭端口，模拟无网/上游不可达。
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	serverURL := server.URL
	server.Close()
	env := newTestEnv(t, nil, &http.Client{Timeout: 500 * time.Millisecond})
	env.mustCreateProvider(t, "offline", serverURL, "", "", true)
	bookID := env.insertBook("Offline Book", "本地标题", "", nil)

	result, apiErr := env.service.Refresh(context.Background(), bookID, true)
	if apiErr != nil {
		t.Fatalf("无网时应降级成功，得到 %+v", apiErr)
	}
	if len(result.FailedSources) == 0 {
		t.Fatalf("应记录失败来源: %+v", result)
	}
	var title string
	var status string
	if err := env.db.QueryRow(`SELECT m.title, b.status FROM book_metadata m JOIN books b ON b.id = m.book_id WHERE b.id = ?`, bookID).
		Scan(&title, &status); err != nil {
		t.Fatal(err)
	}
	if title != "本地标题" || status != "ready" {
		t.Fatalf("本地元数据或 ready 状态被改变: %q %q", title, status)
	}
}

func TestProviderCRUDNeverReturnsAuthValue(t *testing.T) {
	env := newTestEnv(t, nil, nil)
	authValue := "super-secret-token"
	authHeader := "Authorization"
	provider, apiErr := env.service.CreateProvider(context.Background(), ProviderInput{
		Name: "private", BaseURL: "https://example.com", AuthHeader: &authHeader,
		AuthValue: &authValue, Enabled: true, Priority: 10,
	})
	if apiErr != nil {
		t.Fatalf("CreateProvider() = %+v", apiErr)
	}
	if !provider.HasAuthValue || provider.AuthHeader != "Authorization" {
		t.Fatalf("provider = %+v", provider)
	}
	raw, _ := json.Marshal(provider)
	if strings.Contains(string(raw), authValue) {
		t.Fatalf("响应泄露认证值: %s", raw)
	}
	summaries, builtin, apiErr := env.service.ListProviders(context.Background())
	if apiErr != nil {
		t.Fatalf("ListProviders() = %+v", apiErr)
	}
	serialized, _ := json.Marshal(summaries)
	if strings.Contains(string(serialized), authValue) {
		t.Fatalf("列表泄露认证值: %s", serialized)
	}
	if len(builtin) != 0 {
		t.Fatalf("未配置内置 provider，得到 %v", builtin)
	}
}

func TestProviderRejectsPrivateURLUnlessAllowed(t *testing.T) {
	env := newTestEnv(t, nil, nil)
	_, apiErr := env.service.CreateProvider(context.Background(), ProviderInput{
		Name: "ssrf", BaseURL: "http://127.0.0.1:9000", Enabled: true, Priority: 1,
	})
	if apiErr == nil || apiErr.Reason != "blocked_url" {
		t.Fatalf("私网地址应被拒绝: %+v", apiErr)
	}
	provider, apiErr := env.service.CreateProvider(context.Background(), ProviderInput{
		Name: "lan", BaseURL: "http://127.0.0.1:9000", Enabled: true, Priority: 1, AllowPrivate: true,
	})
	if apiErr != nil {
		t.Fatalf("显式 allowPrivate 应允许: %+v", apiErr)
	}
	if !provider.AllowPrivate {
		t.Fatal("allowPrivate 未保存")
	}
}

func TestFieldPriorityValidation(t *testing.T) {
	env := newTestEnv(t, nil, nil)
	apiErr := env.service.PutFieldPriority(context.Background(), map[string][]string{
		"title":  {"openlibrary", "google"},
		"author": {"google"},
	})
	if apiErr != nil {
		t.Fatalf("PutFieldPriority() = %+v", apiErr)
	}
	priority, apiErr := env.service.GetFieldPriority(context.Background())
	if apiErr != nil {
		t.Fatalf("GetFieldPriority() = %+v", apiErr)
	}
	if len(priority["title"]) != 2 || priority["title"][0] != "openlibrary" {
		t.Fatalf("priority = %+v", priority)
	}
	apiErr = env.service.PutFieldPriority(context.Background(), map[string][]string{"bogus": {"x"}})
	if apiErr == nil || apiErr.Field != "bogus" {
		t.Fatalf("未知字段应被拒绝: %+v", apiErr)
	}
}

func (e *testEnv) mustCreateProvider(t *testing.T, name, baseURL, authHeader, authValue string, allowPrivate bool) {
	t.Helper()
	input := ProviderInput{
		Name: name, BaseURL: baseURL, AuthHeader: &authHeader, Enabled: true,
		Priority: 10, AllowPrivate: allowPrivate,
	}
	if authValue != "" {
		value := authValue
		input.AuthValue = &value
	}
	if _, apiErr := e.service.CreateProvider(context.Background(), input); apiErr != nil {
		t.Fatalf("CreateProvider(%s) = %+v", name, apiErr)
	}
}

func makePNG(t *testing.T, width, height int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.Set(x, y, color.RGBA{R: 100, G: 150, B: 200, A: 255})
		}
	}
	var buffer bytes.Buffer
	if err := png.Encode(&buffer, img); err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

func contains(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}

func TestPreferredCandidateHonorsFieldPriority(t *testing.T) {
	// 两个 provider 返回不同候选；默认按评分，配置优先级后按来源顺序。
	high := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{
			"results": []any{map[string]any{"title": "高分标题"}},
		})
	}))
	defer high.Close()
	low := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{
			"results": []any{map[string]any{"title": "低分标题", "publisher": "优先出版社"}},
		})
	}))
	defer low.Close()
	env := newTestEnv(t, nil, nil)
	env.mustCreateProvider(t, "primary", high.URL, "", "", true)
	env.mustCreateProvider(t, "secondary", low.URL, "", "", true)
	bookID := env.insertBook("Priority Book", "", "", nil)

	if err := env.service.PutFieldPriority(context.Background(), map[string][]string{
		"title": {"secondary"},
	}); err != nil {
		t.Fatal(err)
	}
	result, apiErr := env.service.Refresh(context.Background(), bookID, false)
	if apiErr != nil {
		t.Fatalf("Refresh() = %+v", apiErr)
	}
	if result.MetadataSource != "secondary" {
		t.Fatalf("应优先使用配置的来源，actual=%q", result.MetadataSource)
	}
	var publisher sql.NullString
	if err := env.db.QueryRow(`SELECT publisher FROM book_metadata WHERE book_id = ?`, bookID).Scan(&publisher); err != nil {
		t.Fatal(err)
	}
	if publisher.String != "优先出版社" {
		t.Fatalf("publisher = %q", publisher.String)
	}
}

func TestRefreshRejectsNonImageCover(t *testing.T) {
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/search":
			json.NewEncoder(w).Encode(map[string]any{
				"results": []any{map[string]any{
					"title":    "HTML Cover",
					"coverUrl": server.URL + "/cover.html",
				}},
			})
		case "/cover.html":
			w.Header().Set("Content-Type", "text/html")
			w.Write([]byte("<html><body>not an image</body></html>"))
		}
	}))
	defer server.Close()
	env := newTestEnv(t, nil, server.Client())
	env.mustCreateProvider(t, "htmlcover", server.URL, "", "", true)
	bookID := env.insertBook("HTML Cover", "", "", nil)

	result, apiErr := env.service.Refresh(context.Background(), bookID, true)
	if apiErr != nil {
		t.Fatalf("封面失败不应让 refresh 整体失败: %+v", apiErr)
	}
	if result.CoverFilled {
		t.Fatal("HTML 响应不应被当作封面")
	}
	var coverID sql.NullString
	if err := env.db.QueryRow(`SELECT cover_resource_id FROM book_metadata WHERE book_id = ?`, bookID).Scan(&coverID); err != nil {
		t.Fatal(err)
	}
	if coverID.Valid {
		t.Fatalf("book_metadata.cover_resource_id = %q，期望 NULL", coverID.String)
	}
	// 派生目录不应留下任何文件。
	if matches, err := filepath.Glob(filepath.Join(env.cacheDir, "covers", bookID, "*", "*.jpg")); err == nil && len(matches) > 0 {
		t.Fatalf("非法封面不应写入派生文件: %v", matches)
	}
}
