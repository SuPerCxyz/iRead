package httpapi

import (
	"net/http"
	"net/url"
	"os/exec"
	"strings"
	"testing"
	"time"

	"iread/server/internal/library"
	"iread/server/internal/reader/epub/epubtest"
	"iread/server/internal/store"
)

func TestFullTextIndexAndSearch(t *testing.T) {
	env, start := newRealIndexingTestEnv(t)
	start()
	sample, err := epubtest.Build(epubtest.Options{})
	if err != nil {
		t.Fatal(err)
	}
	for name, content := range map[string][]byte{
		"table.fb2":  []byte(`<FictionBook><body><section><table><tr><td>原生检索</td></tr></table><p>末行</p></section></body></FictionBook>`),
		"notes.txt":  []byte("章节\r文字搜索\r\n" + strings.Repeat("matching page\n", 53)),
		"story.epub": sample.Data,
		"readme.md":  []byte("标题\n# 初识搜索"),
	} {
		upload := env.uploadReaderFile(t, name, content)
		waitIndexReady(t, env, *upload.TaskID, *upload.BookID)
	}
	const route = "/api/v1/search"
	readingData[any](t, env.request(http.MethodPost, route+"/index", "", ""), 202)
	deadline := time.Now().Add(5 * time.Second)
	for {
		status := readingData[library.SearchStatus](t, env.request(http.MethodGet, route+"/index", "", ""), 200)
		if !status.Running {
			if status.Failed != 0 || status.Indexed != 4 || status.Pending != 0 {
				t.Fatalf("index %+v", status)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("search timeout")
		}
		time.Sleep(10 * time.Millisecond)
	}
	type page struct {
		Items []store.SearchHit
		Next  *string
	}
	search := func(q, before string) page {
		return readingData[page](t, env.request(http.MethodGet, route+"?q="+url.QueryEscape(q)+before, "", ""), 200)
	}
	for query, n := range map[string]int{"原生检索": 1, "第二": 0, "搜索": 2, "文字搜": 1, "hello epub": 1, "second CHAPTER": 1, `" AND "`: 0, "*": 0} {
		result := search(query, "")
		if len(result.Items) != n {
			t.Fatalf("query %s got %d", query, len(result.Items))
		}
		if query == "second CHAPTER" && (result.Items[0].Kind != "chapter" || result.Items[0].Number != 2) {
			t.Fatal("invalid chapter")
		}
	}
	if hit := search("文字搜", "").Items[0]; hit.IndexVersion < 1 || hit.Number != 2 {
		t.Fatalf("wrong text target %+v", hit)
	}
	first := search("matching", "")
	if len(first.Items) != 50 || first.Next == nil || len(search("matching", "&before="+*first.Next).Items) != 3 {
		t.Fatal("invalid pagination")
	}
}

func TestFullTextOfficeAndPDF(t *testing.T) {
	tool, err := exec.LookPath("soffice")
	if err != nil {
		t.Skip("requires LibreOffice Writer")
	}
	if _, err = exec.LookPath("pdftotext"); err != nil {
		t.Skip("requires Poppler")
	}
	env, start := newRealIndexingTestEnv(t)
	start()
	documents := writerDocumentSamples(t, tool)
	var pdf []byte
	for ext, content := range documents {
		upload := env.uploadReaderFile(t, "office."+ext, content)
		waitIndexReady(t, env, *upload.TaskID, *upload.BookID)
		if pdf == nil {
			preview := getTestDocumentPreview(t, env, *upload.BookID)
			pdf = env.request(http.MethodGet, preview.ContentHref, "", "").Body.Bytes()
		}
	}
	upload := env.uploadReaderFile(t, "original.pdf", pdf)
	waitIndexReady(t, env, *upload.TaskID, *upload.BookID)
	readingData[any](t, env.request(http.MethodPost, "/api/v1/search/index", "", ""), 202)
	deadline := time.Now().Add(15 * time.Second)
	for {
		status := readingData[library.SearchStatus](t, env.request(http.MethodGet, "/api/v1/search/index", "", ""), 200)
		if !status.Running {
			if status.Failed > 0 || status.Indexed != 5 || status.Skipped != 0 {
				t.Fatalf("index: %+v", status)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("index timed out")
		}
		time.Sleep(20 * time.Millisecond)
	}
	results := readingData[struct{ Items []store.SearchHit }](t, env.request(http.MethodGet, "/api/v1/search?q=Preview", "", ""), 200)
	if len(results.Items) != 5 {
		t.Fatalf("hits=%+v", results)
	}
	for _, hit := range results.Items {
		if hit.Number != 1 || hit.Kind != "page" {
			t.Fatalf("wrong location: %+v", hit)
		}
	}
}
