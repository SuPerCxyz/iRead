package httpapi

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"iread/server/internal/covers"
	"iread/server/internal/library"
	"iread/server/internal/metadata"
	"iread/server/internal/metadataservice"
	"iread/server/internal/store"
)

type metadataHTTPEnv struct {
	t       *testing.T
	mux     *http.ServeMux
	store   *store.Store
	db      *sql.DB
	service *metadataservice.Service
}

func newMetadataHTTPEnv(t *testing.T, upstream *httptest.Server) *metadataHTTPEnv {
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
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	var client metadata.HTTPDoer
	if upstream != nil {
		client = upstream.Client()
	}
	service, err := metadataservice.NewService(metadataservice.Config{
		Store:      database,
		CacheDir:   cacheDir,
		Logger:     logger,
		Auto:       true,
		HTTPClient: client,
	})
	if err != nil {
		_ = database.Close()
		t.Fatal(err)
	}
	handlers, err := NewMetadataHandlers(service, allowAllMiddleware, allowAllMiddleware)
	if err != nil {
		_ = database.Close()
		t.Fatal(err)
	}
	// 书库路由也必须注册，验证 /api/v1/books 子树不冲突。
	libraryService, err := library.NewService(library.Config{
		Store: database, BooksDir: booksDir, CacheDir: cacheDir, Logger: logger,
	})
	if err != nil {
		_ = database.Close()
		t.Fatal(err)
	}
	libraryHandlers, err := NewLibraryHandlers(LibraryOptions{
		Service: libraryService, Store: database, Logger: logger,
		RequireAuth: allowAllMiddleware, RequireCSRF: allowAllMiddleware,
	})
	if err != nil {
		_ = database.Close()
		t.Fatal(err)
	}
	raw, err := sql.Open("sqlite", filepath.Join(dbDir, "iread.db"))
	if err != nil {
		_ = database.Close()
		t.Fatal(err)
	}
	raw.SetMaxOpenConns(1)
	mux := http.NewServeMux()
	libraryHandlers.RegisterLibraryRoutes(mux)
	handlers.RegisterMetadataRoutes(mux)
	env := &metadataHTTPEnv{t: t, mux: mux, store: database, db: raw, service: service}
	t.Cleanup(func() {
		_ = raw.Close()
		_ = database.Close()
	})
	return env
}

func (e *metadataHTTPEnv) request(method, target string, body any) *httptest.ResponseRecorder {
	e.t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			e.t.Fatal(err)
		}
		reader = bytes.NewReader(raw)
	}
	request := httptest.NewRequest(method, target, reader)
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	recorder := httptest.NewRecorder()
	e.mux.ServeHTTP(recorder, request)
	return recorder
}

func (e *metadataHTTPEnv) insertBook(bookID, title string) {
	e.t.Helper()
	now := "2026-11-16T12:00:00.000000000Z"
	if _, err := e.db.Exec(`
		INSERT INTO books (id, display_title, format, status, index_version, created_at, updated_at)
		VALUES (?, ?, 'epub', 'ready', 1, ?, ?)`, bookID, title, now, now); err != nil {
		e.t.Fatal(err)
	}
	if _, err := e.db.Exec(`
		INSERT INTO book_files (book_id, original_file_name, extension, media_type, sha256, byte_size, storage_rel_path, created_at)
		VALUES (?, ?, 'epub', 'application/epub+zip', ?, 1, ?, ?)`,
		bookID, title+".epub", strings.Repeat("a", 64), bookID+"/f.epub", now); err != nil {
		e.t.Fatal(err)
	}
	if _, err := e.db.Exec(`
		INSERT INTO book_metadata (book_id, extraction_status, updated_at) VALUES (?, 'ok', ?)`,
		bookID, now); err != nil {
		e.t.Fatal(err)
	}
}

func TestMetadataRoutesRequireAuth(t *testing.T) {
	env := newMetadataHTTPEnv(t, nil)
	// 重新构造一组 fail-closed handler，验证未注入认证时拒绝一切。
	handlers, err := NewMetadataHandlers(env.service, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	handlers.RegisterMetadataRoutes(mux)
	bookID := strings.Repeat("a", 32)
	for _, target := range []string{
		"/api/v1/metadata/providers",
		"/api/v1/metadata/field-priority",
		"/api/v1/books/" + bookID + "/metadata/candidates",
	} {
		recorder := httptest.NewRecorder()
		mux.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, target, nil))
		if recorder.Code != http.StatusUnauthorized {
			t.Fatalf("%s status = %d，期望 401", target, recorder.Code)
		}
	}
}

func TestMetadataProviderEndpoints(t *testing.T) {
	env := newMetadataHTTPEnv(t, nil)
	body := map[string]any{
		"name": "custom", "baseUrl": "https://example.com/api",
		"authHeader": "X-Api-Key", "authValue": "hidden", "enabled": true, "priority": 5,
	}
	created := env.request(http.MethodPost, "/api/v1/metadata-providers", body)
	if created.Code != http.StatusCreated {
		t.Fatalf("创建 status = %d body=%s", created.Code, created.Body.String())
	}
	if strings.Contains(created.Body.String(), "hidden") {
		t.Fatal("创建响应泄露 authValue")
	}
	var envelope struct {
		Data struct {
			ID           string `json:"id"`
			Name         string `json:"name"`
			HasAuthValue bool   `json:"hasAuthValue"`
		} `json:"data"`
	}
	if err := json.Unmarshal(created.Body.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	if envelope.Data.ID == "" || !envelope.Data.HasAuthValue {
		t.Fatalf("创建响应 = %+v", envelope.Data)
	}

	listed := env.request(http.MethodGet, "/api/v1/metadata/providers", nil)
	if listed.Code != http.StatusOK {
		t.Fatalf("列表 status = %d", listed.Code)
	}
	if strings.Contains(listed.Body.String(), "hidden") {
		t.Fatal("列表泄露 authValue")
	}

	updated := env.request(http.MethodPut, "/api/v1/metadata-providers/"+envelope.Data.ID, map[string]any{
		"name": "renamed", "baseUrl": "https://example.com/api", "enabled": false, "priority": 9,
	})
	if updated.Code != http.StatusOK || !strings.Contains(updated.Body.String(), "renamed") ||
		!strings.Contains(updated.Body.String(), `"authHeader":"X-Api-Key"`) || !strings.Contains(updated.Body.String(), `"hasAuthValue":true`) {
		t.Fatalf("更新 status = %d body=%s", updated.Code, updated.Body.String())
	}

	removed := env.request(http.MethodDelete, "/api/v1/metadata-providers/"+envelope.Data.ID, nil)
	if removed.Code != http.StatusNoContent {
		t.Fatalf("删除 status = %d", removed.Code)
	}
	if again := env.request(http.MethodDelete, "/api/v1/metadata-providers/"+envelope.Data.ID, nil); again.Code != http.StatusNotFound {
		t.Fatalf("重复删除 status = %d", again.Code)
	}
}

func TestMetadataProviderReconfigurationUsesNewConnection(t *testing.T) {
	oldRequests, newRequests := make(chan string, 8), make(chan string, 8)
	upstream := func(requests chan<- string, header, publisher string) *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			requests <- r.Header.Get(header)
			json.NewEncoder(w).Encode(map[string]any{"results": []map[string]string{{
				"publisher": publisher, "subtitle": "upstream subtitle",
			}}})
		}))
	}
	oldSource, newSource := upstream(oldRequests, "X-Old-Auth", "Old Publisher"), upstream(newRequests, "X-New-Auth", "New Publisher")
	defer oldSource.Close()
	defer newSource.Close()
	env := newMetadataHTTPEnv(t, nil)
	request := func(method, path string, body any, want int) string {
		t.Helper()
		response := env.request(method, path, body)
		if response.Code != want {
			t.Fatalf("%s %s status = %d, want %d: %s", method, path, response.Code, want, response.Body)
		}
		if strings.Contains(response.Body.String(), "fixture-secret") {
			t.Fatal("provider response returned a credential")
		}
		return response.Body.String()
	}
	providerPath := "/api/v1/metadata-providers"
	create := map[string]any{
		"name": "Fixture", "baseUrl": oldSource.URL, "authHeader": "X-Old-Auth",
		"authValue": "old-fixture-secret", "allowPrivate": true,
	}
	created := request(http.MethodPost, providerPath, create, http.StatusCreated)
	var envelope struct {
		Data struct{ ID string } `json:"data"`
	}
	if err := json.Unmarshal([]byte(created), &envelope); err != nil || envelope.Data.ID == "" {
		t.Fatalf("invalid created provider: %v", err)
	}
	providerPath += "/" + envelope.Data.ID

	bookID := strings.Repeat("e", 32)
	env.insertBook(bookID, "Cache fixture")
	bookPath := "/api/v1/books/" + bookID + "/metadata/"
	request(http.MethodPatch, bookPath+"manual", map[string]any{"subtitle": nil}, http.StatusOK)
	for range 2 {
		cached := request(http.MethodGet, bookPath+"candidates", nil, http.StatusOK)
		if !strings.Contains(cached, "Old Publisher") {
			t.Fatalf("old provider did not seed the cache: %s", cached)
		}
	}
	if len(oldRequests) != 1 || <-oldRequests != "old-fixture-secret" {
		t.Fatal("expected exactly one authenticated request to seed the cache")
	}

	for _, patch := range []map[string]any{
		{"name": "Fixture", "baseUrl": newSource.URL, "allowPrivate": true},
		{"name": "Fixture", "baseUrl": oldSource.URL, "authHeader": "X-New-Auth", "allowPrivate": true},
	} {
		rejected := request(http.MethodPut, providerPath, patch, http.StatusUnprocessableEntity)
		if !strings.Contains(rejected, "credential_update_required") {
			t.Fatalf("missing credential update message: %s", rejected)
		}
	}
	if len(newRequests) != 0 || !strings.Contains(request(http.MethodGet, bookPath+"candidates", nil, http.StatusOK), "Old Publisher") || len(oldRequests) != 0 {
		t.Fatal("rejected edits changed the existing connection or its cache")
	}

	updated := map[string]any{
		"name": "Fixture", "baseUrl": newSource.URL, "authHeader": "X-New-Auth",
		"authValue": "new-fixture-secret", "allowPrivate": true,
	}
	request(http.MethodPut, providerPath, updated, http.StatusOK)
	refresh := request(http.MethodPost, bookPath+"refresh", nil, http.StatusOK)
	if !strings.Contains(refresh, `"filledFields":["publisher"]`) || !strings.Contains(refresh, `"metadataSource":"Fixture"`) {
		t.Fatalf("new provider did not fill only the unprotected field: %s", refresh)
	}
	if len(newRequests) != 1 || <-newRequests != "new-fixture-secret" {
		t.Fatal("refresh did not query the new connection with its own credential")
	}
	var publisher string
	if err := env.db.QueryRow(`SELECT publisher FROM book_metadata WHERE book_id = ?`, bookID).Scan(&publisher); err != nil || publisher != "New Publisher" {
		t.Fatalf("did not store the new publisher: %q, %v", publisher, err)
	}

	updated["authValue"] = ""
	cleared := request(http.MethodPut, providerPath, updated, http.StatusOK)
	if !strings.Contains(cleared, `"hasAuthValue":false`) {
		t.Fatal("explicit clear did not remove the credential")
	}
	request(http.MethodGet, bookPath+"candidates", nil, http.StatusOK)
	if len(newRequests) != 1 || <-newRequests != "" {
		t.Fatal("the updated configuration still reused a prior authorization or result")
	}
}

func TestMetadataProviderAliasPathAndList(t *testing.T) {
	env := newMetadataHTTPEnv(t, nil)
	// 别名路径与规范路径共享同一资源。
	created := env.request(http.MethodPost, "/api/v1/metadata/providers", map[string]any{
		"name": "alias", "baseUrl": "https://example.com", "enabled": true,
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("别名创建 status = %d body=%s", created.Code, created.Body.String())
	}
	listed := env.request(http.MethodGet, "/api/v1/metadata-providers", nil)
	if listed.Code != http.StatusOK || !strings.Contains(listed.Body.String(), "alias") {
		t.Fatalf("规范路径列表 status = %d body=%s", listed.Code, listed.Body.String())
	}
	var envelope struct {
		Data struct {
			Id      string   `json:"id"`
			Builtin []string `json:"builtin"`
		} `json:"data"`
	}
	if err := json.Unmarshal(listed.Body.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	if len(envelope.Data.Builtin) != 0 {
		t.Fatalf("未配置内置 provider，得到 %v", envelope.Data.Builtin)
	}
	var providerList struct {
		Data struct {
			Providers []struct {
				ID string `json:"id"`
			} `json:"providers"`
		} `json:"data"`
	}
	if err := json.Unmarshal(listed.Body.Bytes(), &providerList); err != nil {
		t.Fatal(err)
	}
	if len(providerList.Data.Providers) != 1 {
		t.Fatalf("providers = %+v", providerList.Data.Providers)
	}
}

func TestMetadataProviderRejectsSSRF(t *testing.T) {
	env := newMetadataHTTPEnv(t, nil)
	recorder := env.request(http.MethodPost, "/api/v1/metadata/providers", map[string]any{
		"name": "ssrf", "baseUrl": "http://169.254.169.254/latest", "enabled": true,
	})
	if recorder.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d body=%s", recorder.Code, recorder.Body.String())
	}
	var envelope libraryErrorEnvelope
	if err := json.Unmarshal(recorder.Body.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	if envelope.Error.Details["reason"] != "blocked_url" {
		t.Fatalf("details = %+v", envelope.Error.Details)
	}
}

func TestMetadataFieldPriorityEndpoint(t *testing.T) {
	env := newMetadataHTTPEnv(t, nil)
	put := env.request(http.MethodPut, "/api/v1/metadata/field-priority", map[string]any{
		"priority": map[string][]string{"title": {"openlibrary", "google"}},
	})
	if put.Code != http.StatusOK {
		t.Fatalf("PUT status = %d body=%s", put.Code, put.Body.String())
	}
	get := env.request(http.MethodGet, "/api/v1/metadata/field-priority", nil)
	if get.Code != http.StatusOK || !strings.Contains(get.Body.String(), "openlibrary") {
		t.Fatalf("GET status = %d body=%s", get.Code, get.Body.String())
	}
}

func TestMetadataCandidatesAndRefreshEndpoints(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{
			"results": []any{map[string]any{
				"title":     "远端标题",
				"authors":   []string{"远端作者"},
				"publisher": "远端出版社",
			}},
		})
	}))
	defer upstream.Close()
	env := newMetadataHTTPEnv(t, upstream)
	provider := env.request(http.MethodPost, "/api/v1/metadata/providers", map[string]any{
		"name": "mock", "baseUrl": upstream.URL, "enabled": true, "priority": 1, "allowPrivate": true,
	})
	if provider.Code != http.StatusCreated {
		t.Fatalf("provider status = %d body=%s", provider.Code, provider.Body.String())
	}
	bookID := strings.Repeat("b", 32)
	env.insertBook(bookID, "Local Title")

	candidates := env.request(http.MethodGet, "/api/v1/books/"+bookID+"/metadata/candidates", nil)
	if candidates.Code != http.StatusOK {
		t.Fatalf("candidates status = %d body=%s", candidates.Code, candidates.Body.String())
	}
	if !strings.Contains(candidates.Body.String(), "远端标题") {
		t.Fatalf("candidates = %s", candidates.Body.String())
	}

	refresh := env.request(http.MethodPost, "/api/v1/books/"+bookID+"/metadata/refresh", nil)
	if refresh.Code != http.StatusOK {
		t.Fatalf("refresh status = %d body=%s", refresh.Code, refresh.Body.String())
	}
	if !strings.Contains(refresh.Body.String(), "publisher") {
		t.Fatalf("refresh = %s", refresh.Body.String())
	}

	// apply 只写选中字段；未知字段必须被严格 JSON 拒绝。
	apply := env.request(http.MethodPost, "/api/v1/books/"+bookID+"/metadata/apply", map[string]any{
		"source": "manual", "language": "zh",
	})
	if apply.Code != http.StatusOK {
		t.Fatalf("apply status = %d body=%s", apply.Code, apply.Body.String())
	}
	unknown := env.request(http.MethodPost, "/api/v1/books/"+bookID+"/metadata/apply", map[string]any{
		"bogus": "x",
	})
	if unknown.Code != http.StatusUnprocessableEntity {
		t.Fatalf("未知字段 status = %d body=%s", unknown.Code, unknown.Body.String())
	}

	missing := env.request(http.MethodPost, "/api/v1/books/"+strings.Repeat("f", 32)+"/metadata/refresh", nil)
	if missing.Code != http.StatusNotFound {
		t.Fatalf("未知书籍 status = %d", missing.Code)
	}
	method := env.request(http.MethodGet, "/api/v1/books/"+bookID+"/metadata/refresh", nil)
	if method.Code != http.StatusMethodNotAllowed {
		t.Fatalf("错误方法 status = %d", method.Code)
	}
}

func TestMetadataRefreshReportsCoverCandidateAndReplaceFlag(t *testing.T) {
	var imageData bytes.Buffer
	if err := png.Encode(&imageData, image.NewRGBA(image.Rect(0, 0, 800, 1200))); err != nil {
		t.Fatal(err)
	}
	sink := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("私网授权越过源地址") }))
	defer sink.Close()
	var upstream *httptest.Server
	upstream = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/search":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"results": []any{map[string]any{
					"title":    "远端书名",
					"coverUrl": upstream.URL + "/cover.png",
				}},
			})
		case "/redirect":
			http.Redirect(w, r, sink.URL, http.StatusFound)
		case "/cover.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(imageData.Bytes())
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()

	env := newMetadataHTTPEnv(t, nil)
	provider := env.request(http.MethodPost, "/api/v1/metadata/providers", map[string]any{
		"name": "covermock", "baseUrl": upstream.URL, "enabled": true, "priority": 1, "allowPrivate": true,
	})
	if provider.Code != http.StatusCreated {
		t.Fatalf("provider status = %d body=%s", provider.Code, provider.Body.String())
	}
	bookID := strings.Repeat("d", 32)
	env.insertBook(bookID, "本地书名")
	if _, err := env.db.Exec(`UPDATE book_metadata SET cover_resource_id = 'cover:1', cover_source = 'old' WHERE book_id = ?`, bookID); err != nil {
		t.Fatal(err)
	}

	refresh := env.request(http.MethodPost, "/api/v1/books/"+bookID+"/metadata/refresh", nil)
	if refresh.Code != http.StatusOK {
		t.Fatalf("refresh status = %d body=%s", refresh.Code, refresh.Body.String())
	}
	var refreshBody struct {
		Data struct {
			CoverFilled    bool `json:"coverFilled"`
			CoverCandidate *struct {
				URL    string `json:"url"`
				Source string `json:"source"`
			} `json:"coverCandidate"`
		} `json:"data"`
	}
	if err := json.Unmarshal(refresh.Body.Bytes(), &refreshBody); err != nil {
		t.Fatal(err)
	}
	if refreshBody.Data.CoverFilled || refreshBody.Data.CoverCandidate == nil ||
		refreshBody.Data.CoverCandidate.URL == "" || refreshBody.Data.CoverCandidate.Source != "covermock" {
		t.Fatalf("refresh = %s", refresh.Body.String())
	}

	previewPath := "/api/v1/books/" + bookID + "/cover-preview"
	preview := env.request(http.MethodPost, previewPath, map[string]string{"url": refreshBody.Data.CoverCandidate.URL})
	if preview.Code != 200 || preview.Header().Get("Content-Type") != "image/jpeg" || !bytes.HasPrefix(preview.Body.Bytes(), []byte{255, 216}) {
		t.Fatalf("invalid preview %d", preview.Code)
	}
	readingData[any](t, env.request(http.MethodPost, previewPath, map[string]string{"url": upstream.URL + "/unknown"}), 404)
	if err := env.store.SetContentPrivacy(t.Context(), bookID, true); err != nil {
		t.Fatal(err)
	}
	readingData[any](t, env.request(http.MethodPost, previewPath, map[string]string{"url": refreshBody.Data.CoverCandidate.URL}), 403)
	if err := env.store.SetContentPrivacy(t.Context(), bookID, false); err != nil {
		t.Fatal(err)
	}
	for _, url := range []string{sink.URL + "/cover.png", upstream.URL + "/redirect"} {
		denied := env.request(http.MethodPost, "/api/v1/books/"+bookID+"/metadata/apply", map[string]any{"source": "covermock", "coverUrl": url, "replaceCover": true})
		if denied.Code != 422 || !strings.Contains(denied.Body.String(), "blocked_url") {
			t.Fatalf("denied %d %s", denied.Code, denied.Body.String())
		}
	}
	apply := env.request(http.MethodPost, "/api/v1/books/"+bookID+"/metadata/apply", map[string]any{
		"source":   refreshBody.Data.CoverCandidate.Source,
		"coverUrl": refreshBody.Data.CoverCandidate.URL, "replaceCover": true,
	})
	if apply.Code != http.StatusOK || !strings.Contains(apply.Body.String(), `"coverFilled":true`) {
		t.Fatalf("apply status = %d body=%s", apply.Code, apply.Body.String())
	}

	detail := env.request(http.MethodGet, "/api/v1/books/"+bookID, nil)
	if detail.Code != http.StatusOK {
		t.Fatalf("detail status = %d body=%s", detail.Code, detail.Body.String())
	}
	var detailBody struct {
		Data struct {
			Cover *struct {
				Href string `json:"href"`
			} `json:"cover"`
		} `json:"data"`
	}
	if err := json.Unmarshal(detail.Body.Bytes(), &detailBody); err != nil {
		t.Fatal(err)
	}
	if detailBody.Data.Cover == nil || !strings.Contains(detailBody.Data.Cover.Href, "&u=cover%3A1%3A") {
		t.Fatalf("替换后封面地址应带缓存版本: %s", detail.Body.String())
	}
	cover := env.request(http.MethodGet, detailBody.Data.Cover.Href, nil)
	if cover.Code != http.StatusOK {
		t.Fatalf("封面读取 status = %d body=%s", cover.Code, cover.Body.String())
	}
	if _, err := env.db.Exec("UPDATE metadata_providers SET enabled=0"); err != nil {
		t.Fatal(err)
	}
	readingData[any](t, env.request(http.MethodPost, previewPath, map[string]string{"url": refreshBody.Data.CoverCandidate.URL}), 422)

}

func TestMetadataRouteDoesNotShadowBookDetail(t *testing.T) {
	env := newMetadataHTTPEnv(t, nil)
	bookID := strings.Repeat("c", 32)
	env.insertBook(bookID, "Shadow Check")
	detail := env.request(http.MethodGet, "/api/v1/books/"+bookID, nil)
	if detail.Code != http.StatusOK {
		t.Fatalf("书籍详情 status = %d body=%s", detail.Code, detail.Body.String())
	}
	if !strings.Contains(detail.Body.String(), "Shadow Check") {
		t.Fatalf("详情被元数据路由遮蔽: %s", detail.Body.String())
	}
}

func TestContentPrivacyDeniesMetadata(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("unexpected external metadata query") }))
	defer upstream.Close()
	env := newMetadataHTTPEnv(t, upstream)
	readingData[any](t, env.request(http.MethodPost, "/api/v1/metadata/providers", map[string]any{"name": "mock", "baseUrl": upstream.URL, "enabled": true, "priority": 1, "allowPrivate": true}), 201)
	id := strings.Repeat("a", 32)
	env.insertBook(id, "私人标题")
	base := "/api/v1/books/" + id
	for _, rule := range []struct{ route, key string }{{base + "/privacy", "private"}, {"/api/v1/settings/privacy", "offline"}} {
		readingData[any](t, env.request(http.MethodPut, rule.route, map[string]bool{rule.key: true}), 200)
		if value := readingData[map[string]any](t, env.request(http.MethodGet, rule.route, nil), 200); value[rule.key] != true {
			t.Fatal("privacy flag missing")
		}
		readingData[any](t, env.request(http.MethodGet, base+"/metadata/candidates?q=privateWord", nil), 403)
		readingData[any](t, env.request(http.MethodPost, base+"/metadata/refresh", nil), 403)
		readingData[any](t, env.request(http.MethodPut, rule.route, map[string]bool{rule.key: false}), 200)
	}
	response := env.request(http.MethodGet, "/api/v1/settings/privacy/activity", nil)
	log := readingData[struct{ Items []store.ContentAccess }](t, response, 200)
	if len(log.Items) != 4 || log.Items[0].Allowed || strings.Contains(response.Body.String(), "privateWord") || strings.Contains(response.Body.String(), "私人标题") {
		t.Fatal("unexpected privacy log")
	}
}

func TestLegacyExternalCoverSurvivesReindex(t *testing.T) {
	env := newMetadataHTTPEnv(t, nil)
	id := strings.Repeat("e", 32)
	env.insertBook(id, "旧版封面")
	if _, err := env.db.Exec("UPDATE book_metadata SET cover_resource_id='cover:1:1',cover_source='mock' WHERE book_id=?", id); err != nil {
		t.Fatal(err)
	}
	var fixture bytes.Buffer
	if err := jpeg.Encode(&fixture, image.NewRGBA(image.Rect(0, 0, 5, 5)), nil); err != nil {
		t.Fatal(err)
	}
	cache, books := t.TempDir(), t.TempDir()
	if err := covers.WriteFiles(cache, id, 1, fixture.Bytes(), fixture.Bytes()); err != nil {
		t.Fatal(err)
	}
	if _, err := library.NewService(library.Config{Store: env.store, BooksDir: books, CacheDir: cache}); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.CreateBookIndexTask(t.Context(), id); err != nil {
		t.Fatal(err)
	}
	task, ok, err := env.store.ClaimNextTask(t.Context(), time.Minute)
	if err != nil || !ok {
		t.Fatalf("claim %v", err)
	}
	if _, err := env.store.FinalizeBookIndexTask(t.Context(), task.ID, store.BookIndexData{ExtractionStatus: "ok"}); err != nil {
		t.Fatal(err)
	}
	detail := readingData[bookDetailDTO](t, env.request("GET", "/api/v1/books/"+id, nil), 200)
	if detail.Cover == nil || !strings.Contains(detail.Cover.Href, "u=cover%3A1%3A1") {
		t.Fatalf("missing original reference %+v", detail.Cover)
	}
	result := env.request("GET", detail.Cover.Href, nil)
	if result.Code != 200 || !bytes.Equal(result.Body.Bytes(), fixture.Bytes()) {
		t.Fatalf("lost cover %d", result.Code)
	}
}
