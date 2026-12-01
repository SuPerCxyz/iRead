package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"iread/server/internal/store"
)

func TestManualMetadataSubsetAndReindex(t *testing.T) {
	env := newMetadataHTTPEnv(t, nil)
	id := strings.Repeat("c", 32)
	env.insertBook(id, "Original")
	ctx := context.Background()
	before, err := env.store.GetBookDetail(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	base := "/api/v1/books/" + id
	if saved := env.request(http.MethodPatch, base+"/metadata/manual", map[string]any{
		"description": "手动简介\r\n第二行",
	}); saved.Code != http.StatusOK {
		t.Fatalf("save description = %d %s", saved.Code, saved.Body.String())
	}
	if detail, err := env.store.GetBookDetail(ctx, id); err != nil ||
		detail.Metadata.Description == nil || *detail.Metadata.Description != "手动简介\n第二行" {
		t.Fatalf("description with line breaks = %+v, %v", detail.Metadata.Description, err)
	}
	if saved := env.request(http.MethodPatch, base+"/metadata/manual", map[string]any{"description": nil}); saved.Code != http.StatusOK {
		t.Fatalf("clear description = %d %s", saved.Code, saved.Body.String())
	}
	if saved := env.request(http.MethodPatch, base+"/metadata/manual", map[string]any{
		"subtitle": "手动副标题", "authors": []string{}, "series": "本地系列", "seriesIndex": 2.5,
	}); saved.Code != http.StatusOK || !strings.Contains(saved.Body.String(), `"updatedFields":["subtitle","authors","series","seriesIndex"]`) {
		t.Fatalf("PATCH = %d %s", saved.Code, saved.Body.String())
	}
	if saved := env.request(http.MethodPatch, base+"/metadata/manual", map[string]any{
		"publisher": nil, "publishedAt": "2024-01",
	}); saved.Code != http.StatusOK {
		t.Fatalf("PATCH = %d %s", saved.Code, saved.Body.String())
	}
	if applied := env.request(http.MethodPost, base+"/metadata/apply", map[string]any{
		"authors": []string{"候选作者"}, "publisher": "候选出版社", "language": "zh",
	}); applied.Code != http.StatusOK || !strings.Contains(applied.Body.String(), `"filledFields":["language"]`) {
		t.Fatalf("apply = %d %s", applied.Code, applied.Body.String())
	}
	task, err := env.store.CreateBookIndexTask(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok, err := env.store.ClaimNextTask(ctx, time.Minute); err != nil || !ok {
		t.Fatalf("claim: %v / %v", ok, err)
	}
	newText, newIndex := "重整结果", 4.0
	if _, err := env.store.FinalizeBookIndexTask(ctx, task.ID, store.BookIndexData{
		Subtitle: &newText, Description: &newText, Authors: []string{newText}, Publisher: &newText, PublishedAt: &newText,
		Language: &newText, Series: &newText, SeriesIndex: &newIndex, ExtractionStatus: "ok",
	}); err != nil {
		t.Fatal(err)
	}
	after, err := env.store.GetBookDetail(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	m := after.Metadata
	if m.Subtitle == nil || *m.Subtitle != "手动副标题" || m.Description != nil || len(m.Authors) != 0 || m.Publisher != nil ||
		m.PublishedAt == nil || *m.PublishedAt != "2024-01" || m.Language == nil || *m.Language != newText ||
		m.Series == nil || *m.Series != "本地系列" || m.SeriesIndex == nil || *m.SeriesIndex != 2.5 {
		t.Fatalf("unpreserved metadata: %+v", m)
	}
	if after.File.SHA256 != before.File.SHA256 || after.File.StorageRelPath != before.File.StorageRelPath ||
		after.File.OriginalFileName != before.File.OriginalFileName || after.DisplayTitle != before.DisplayTitle {
		t.Fatalf("manual metadata affected original identity")
	}
}

func TestManualMetadataRequestValidationAndAuthorization(t *testing.T) {
	env := newMetadataHTTPEnv(t, nil)
	id := strings.Repeat("c", 32)
	env.insertBook(id, "Original")
	path := "/api/v1/books/" + id + "/metadata/manual"
	for _, scenario := range []struct {
		body   string
		status int
	}{
		{`{}`, 422}, {`null`, 422}, {`["subtitle"]`, 422}, {`{"title":"禁止"}`, 422},
		{`{"authors":[null]}`, 422}, {`{"seriesIndex":-1}`, 422},
		{`{"language":"\nzh"}`, 422}, {`{"subtitle":"one","subtitle":"two"}`, 400},
		{`{"subtitle":`, 400}, {`{"subtitle":"one"} {}`, 400},
		{`{"subtitle":"one"} {"publisher":"two"}`, 400}, {`{"subtitle":"one"} null`, 400},
	} {
		request := httptest.NewRequest(http.MethodPatch, path, strings.NewReader(scenario.body))
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		env.mux.ServeHTTP(response, request)
		if response.Code != scenario.status {
			t.Errorf("PATCH %s = %d, want %d: %s", scenario.body, response.Code, scenario.status, response.Body.String())
		}
	}
	for _, scenario := range []struct {
		auth, csrf Middleware
		status     int
	}{{nil, nil, 401}, {allowAllMiddleware, denyCSRFMiddleware, 403}} {
		handlers, err := NewMetadataHandlers(env.service, scenario.auth, scenario.csrf)
		if err != nil {
			t.Fatal(err)
		}
		mux := http.NewServeMux()
		handlers.RegisterMetadataRoutes(mux)
		request := httptest.NewRequest(http.MethodPatch, path, strings.NewReader(`{"subtitle":"禁止"}`))
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, request)
		if response.Code != scenario.status {
			t.Errorf("PATCH status=%d want=%d", response.Code, scenario.status)
		}
	}
	result := env.request(http.MethodPatch, "/api/v1/books/"+strings.Repeat("f", 32)+"/metadata/manual", map[string]any{"identifier": nil})
	if result.Code != http.StatusNotFound {
		t.Fatalf("unknown book = %d", result.Code)
	}
	var marked int
	if err := env.db.QueryRow(`SELECT COUNT(*) FROM book_manual_metadata_fields`).Scan(&marked); err != nil || marked != 0 {
		t.Fatalf("invalid requests wrote %d markers: %v", marked, err)
	}
}
