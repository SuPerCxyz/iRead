package httpapi

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"iread/server/internal/library"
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
	var client *http.Client
	if upstream != nil {
		client = upstream.Client()
	}
	service, err := metadataservice.NewService(metadataservice.Config{
		Store:      database,
		CacheDir:   cacheDir,
		Logger:     logger,
		Auto:       true,
		HTTPClient: client,
		Now:        func() time.Time { return time.Date(2026, 11, 16, 12, 0, 0, 0, time.UTC) },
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
		Service: libraryService, Logger: logger,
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
	if updated.Code != http.StatusOK || !strings.Contains(updated.Body.String(), "renamed") {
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
