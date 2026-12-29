package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"iread/server/internal/store"
)

func TestBatchBookActionsAndSeries(t *testing.T) {
	env := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	ids := []string{}
	name := "银河帝国"
	for _, part := range []string{"two", "one"} {
		upload := env.upload(part+".epub", []byte(part))
		ids = append(ids, *upload.BookID)
		task, ok, err := env.store.ClaimNextTask(t.Context(), time.Minute)
		if err != nil || !ok {
			t.Fatalf("claim %v", err)
		}
		index := float64(3 - len(ids))
		if _, err = env.store.FinalizeBookIndexTask(t.Context(), task.ID, store.BookIndexData{Series: &name, SeriesIndex: &index, ExtractionStatus: "ok"}); err != nil {
			t.Fatal(err)
		}
	}
	batch := func(action, tag string, books []string, status int) {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"bookIds": books, "action": action, "tag": tag})
		readingData[any](t, env.request(http.MethodPost, "/api/v1/books/batch", body, "application/json"), status)
	}
	detail := func() bookDetailDTO {
		return readingData[bookDetailDTO](t, env.request(http.MethodGet, "/api/v1/books/"+ids[0], nil, ""), 200)
	}
	batch("tag", "未完成", []string{ids[0], strings.Repeat("0", 32)}, 404)
	if len(detail().Tags) != 0 {
		t.Fatal("partial batch")
	}
	batch("tag", "科幻", ids, 200)
	batch("tag", "科幻", ids, 200)
	d := detail()
	if len(d.Tags) != 1 || d.Tags[0] != "科幻" || d.Series == nil || *d.Series != name || d.SeriesIndex == nil || *d.SeriesIndex != 2 {
		t.Fatal("book projection mismatch")
	}
	page := env.getList(t, "/api/v1/books?tag=科幻&limit=1")
	if page.Meta.NextCursor == nil {
		t.Fatal("missing cursor")
	}
	readingData[any](t, env.request(http.MethodGet, "/api/v1/books?tag=其他&cursor="+*page.Meta.NextCursor, nil, ""), 400)
	batch("untag", "科幻", ids[:1], 200)
	requireBookIDs(t, env.getList(t, "/api/v1/books?tag=科幻"), ids[1])
	batch("favorite", "", ids, 200)
	if len(env.getList(t, "/api/v1/books?favorites=true").Data) != 2 {
		t.Fatal("favorite not applied")
	}
	bySeries := func(series string, code int) {
		body, _ := json.Marshal(map[string]any{"series": series, "bookIds": ids, "action": "tag", "tag": "范围"})
		readingData[any](t, env.request("POST", "/api/v1/books/batch", body, "application/json"), code)
	}
	bySeries("", 400)
	bySeries("已移出", 409)
	batch("trash", "", ids[1:], 200)
	bySeries(name, 409)
	if len(detail().Tags) > 0 {
		t.Fatal("系列冲突后存在部分写入")
	}
	requireBookIDs(t, env.getList(t, "/api/v1/books?favorites=true"), ids[0])
	requireBookIDs(t, env.getList(t, "/api/v1/books?trash=true"), ids[1])
	if len(env.getList(t, "/api/v1/books?tag=科幻").Data) != 0 {
		t.Fatal("trash leaked into regular tag results")
	}
	batch("restore", "", ids[1:], 200)
	bySeries(name, 200)
	if len(detail().Tags) != 1 {
		t.Fatal("系列批量未生效")
	}
	batch("untag", "范围", ids, 200)
	requireBookIDs(t, env.getList(t, "/api/v1/books?tag=科幻"), ids[1])
	batch("unfavorite", "", ids, 200)
	batch("finish", "", ids, 200)
	series := readingData[struct{ Items []store.SeriesVolume }](t, env.request(http.MethodGet, "/api/v1/series/detail?name="+name, nil, ""), 200)
	if len(series.Items) != 2 || !series.Items[0].Finished || series.Items[0].BookID != ids[1] {
		t.Fatal("series order or progress")
	}
	batch("unfinish", "", ids, 200)
	if detail().Finished || len(env.getList(t, "/api/v1/books?favorites=true").Data) != 0 {
		t.Fatal("undo failed")
	}
}

func TestOrganizationImportsByOriginal(t *testing.T) {
	env := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	id := *env.upload("demo.epub", []byte("abc")).BookID
	other := *env.upload("sample.epub", []byte("abcd")).BookID
	for range 2 {
		task, ok, err := env.store.ClaimNextTask(t.Context(), time.Minute)
		if err != nil || !ok {
			t.Fatal("no task")
		}
		isbn := "9780000000000"
		if _, err := env.store.FinalizeBookIndexTask(t.Context(), task.ID, store.BookIndexData{Identifier: &isbn, ExtractionStatus: "ok"}); err != nil {
			t.Fatal(err)
		}
	}
	detail := func() bookDetailDTO {
		return readingData[bookDetailDTO](t, env.request("GET", "/api/v1/books/"+id, nil, ""), 200)
	}
	first := detail()
	if len(first.Editions) != 1 || first.Editions[0].BookID != other || first.Editions[0].Reason != "identifier" {
		t.Fatal(first.Editions)
	}
	const target = "/api/v1/library/organization"
	input := organizationData{Version: 1, Items: []store.OrganizationItem{{SHA256: first.FileVersion, Title: "ignored", Favorite: true, Tags: []string{"科幻"}}, {SHA256: strings.Repeat("0", 64), Favorite: true}}}
	merge := func(apply bool) store.OrganizationSummary {
		input.Apply = &apply
		body, _ := json.Marshal(input)
		return readingData[store.OrganizationSummary](t, env.request("POST", target, body, "application/json"), 200)
	}
	preview := merge(false)
	if preview.AddedTags != 1 || preview.AddedFavorites != 1 || preview.Unmatched != 1 || len(detail().Tags) != 0 {
		t.Fatal(preview)
	}
	if result := merge(true); result != preview {
		t.Fatal(result)
	}
	if result := merge(true); result.AddedTags != 0 || result.AddedFavorites != 0 {
		t.Fatal(result)
	}
	exported := readingData[organizationData](t, env.request("GET", target, nil, ""), 200)
	if len(exported.Items) != 1 || exported.Items[0].SHA256 != first.FileVersion || exported.Items[0].Title == "ignored" || !exported.Items[0].Favorite || exported.Items[0].Tags[0] != "科幻" {
		t.Fatal("export mismatch")
	}
}

func TestSavedFilters(t *testing.T) {
	env := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	const path = "/api/v1/library/saved-filters"
	request := func(method, suffix, body string) []store.SavedFilter {
		return readingData[struct{ Items []store.SavedFilter }](t, env.request(method, path+suffix, []byte(body), "application/json"), 200).Items
	}
	const body = `{"name":"在读","params":"q=abc&tag=test&shelf=series%3Avolume&readingState=reading&limit=48"}`
	first := request("PUT", "", body)
	second := request("PUT", "", body)
	if len(first) != 1 || len(second) != 1 || first[0] != second[0] || request("GET", "", "")[0] != first[0] {
		t.Fatal("idempotence")
	}
	if env.request("PUT", path, []byte(`{"name":"bad","params":"cursor=abc"}`), "application/json").Code != 400 {
		t.Fatal("invalid filter")
	}
	if len(request("DELETE", "?id="+first[0].ID, "")) != 0 || len(request("GET", "", "")) != 0 {
		t.Fatal("filter removal")
	}
}
