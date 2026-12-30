package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"iread/server/internal/reader/epub"
	"iread/server/internal/store"
)

func readingData[T any](t *testing.T, response *httptest.ResponseRecorder, status int) T {
	t.Helper()
	if response.Code != status {
		t.Fatalf("status %d, want %d: %s", response.Code, status, response.Body)
	}
	var envelope struct{ Data T }
	if err := json.Unmarshal(response.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("parse response: %v", err)
	}
	return envelope.Data
}

func TestReadingEntryCoveringNotesAndLegacyExcerpts(t *testing.T) {
	api := newReaderAPIEnv(t)
	book, version := api.insertBook("pdf")
	other, _ := api.insertBook("pdf")
	seedReadingToolPageCount(t, api, book, 60)
	path := "/api/v1/books/" + book
	entries := "/api/v1/reading-entries?bookId=" + book
	excerpts := "/api/v1/excerpts?bookId=" + book
	chapterBase := path + "/chapter-favorites"
	chapterRequest := func(index, page, top int) string {
		return fmt.Sprintf(`{"fileVersion":%q,"source":"pdf-outline","path":[0,0,0,%d],"titles":["Part","Chapter","Group","Repeated"],"locator":{"page":%d,"left":12,"top":%d},"saved":true}`, version, index, page, top)
	}
	req := func(method, route, body string) *httptest.ResponseRecorder {
		return api.request(method, route, body, true, true, nil)
	}
	readingData[any](t, api.request(http.MethodGet, entries, "", false, false, nil), http.StatusUnauthorized)
	readingData[any](t, api.request(http.MethodPut, chapterBase, chapterRequest(0, 20, 10), true, false, nil), http.StatusForbidden)
	readingData[any](t, req(http.MethodPut, chapterBase, chapterRequest(0, 61, 10)), http.StatusBadRequest)
	readingData[any](t, req(http.MethodPut, chapterBase, strings.Replace(chapterRequest(0, 20, 10), "[0,0,0,0]", "[null]", 1)), http.StatusBadRequest)
	first := readingData[store.ChapterFavorite](t, req(http.MethodPut, chapterBase, chapterRequest(0, 20, 700)), http.StatusOK)
	repeat := readingData[store.ChapterFavorite](t, req(http.MethodPut, chapterBase, chapterRequest(0, 20, 700)), http.StatusOK)
	second := readingData[store.ChapterFavorite](t, req(http.MethodPut, chapterBase, chapterRequest(1, 20, 300)), http.StatusOK)
	if first.ID != repeat.ID || first.ID == second.ID || string(first.Locator) == string(second.Locator) {
		t.Fatalf("目录节点须按真实路径区分并保持幂等: %+v %+v %+v", first, repeat, second)
	}
	chapterItem := fmt.Sprintf("%s/%d", chapterBase, first.ID)
	readingData[any](t, req(http.MethodGet, fmt.Sprintf("/api/v1/books/%s/chapter-favorites/%d", other, first.ID), ""), http.StatusNotFound)
	readingData[store.ChapterFavorite](t, req(http.MethodPut, chapterItem, `{"note":"章节笔记"}`), http.StatusOK)
	retained := readingData[store.ChapterFavorite](t, req(http.MethodPut, chapterItem, `{"saved":false}`), http.StatusOK)
	if retained.ID != first.ID || retained.Note != "章节笔记" || retained.Saved {
		t.Fatalf("取消章节收藏应保留笔记: %+v", retained)
	}

	selectionBody := func(page int, payload string) string {
		return fmt.Sprintf(`{"fileVersion":%q,"locatorType":"pdf-page","locatorPayload":{"locatorVersion":1,"page":%d,"pageOffset":0},
			"rects":[{"page":%d,"left":10,"bottom":10,"right":30,"top":20}],"quote":"真实选文","sectionTitles":["Part","Chapter"],%s}`, version, page, page, payload)
	}
	annotations := path + "/annotations"
	annotation := readingData[store.ReadingAnnotation](t, req(http.MethodPut, annotations, selectionBody(20, `"note":"原始笔记"`)), http.StatusOK)
	itemPath := fmt.Sprintf("%s/%d", annotations, annotation.ID)
	if annotation.Saved || annotation.Highlighted || annotation.Note != "原始笔记" || len(annotation.SectionTitles) != 2 {
		t.Fatalf("单独笔记不应附带收藏或划线: %+v", annotation)
	}
	readingData[any](t, req(http.MethodPut, itemPath, `{"note":"笔记","field":"saved","value":true}`), http.StatusBadRequest)
	readingData[any](t, req(http.MethodPut, itemPath, `{"note":"更新后的笔记"}`), http.StatusOK)
	readingData[any](t, req(http.MethodPut, itemPath, `{"field":"saved","value":true}`), http.StatusOK)
	readingData[any](t, req(http.MethodPut, itemPath, `{"field":"highlighted","value":true}`), http.StatusOK)
	readingData[any](t, req(http.MethodPut, itemPath, `{"field":"saved","value":false}`), http.StatusOK)
	last := readingData[*store.ReadingAnnotation](t, req(http.MethodPut, itemPath, `{"field":"highlighted","value":false}`), http.StatusOK)
	if last != nil {
		t.Fatalf("原契约双关返回 null: %+v", last)
	}
	onlyMarked := readingData[store.ReadingAnnotation](t, req(http.MethodPut, annotations, selectionBody(21, `"field":"highlighted","value":true`)), http.StatusOK)
	type page struct {
		Items  []store.ReadingEntry
		Counts struct{ Total *int }
	}
	result := readingData[page](t, req(http.MethodGet, entries, ""), http.StatusOK)
	if len(result.Items) != 3 {
		t.Fatalf("书摘视图应包含两条章节及一条选段笔记: %+v", result.Items)
	}
	if result.Items[0].Selection == nil || result.Items[0].Selection.ID != annotation.ID || result.Items[0].CreatedAt == nil {
		t.Fatal("较新的选段必须排在更大 ID 的旧章节之前")
	}
	for _, check := range []struct {
		query string
		want  int
	}{
		{"?q=真实选文", 1}, {"?q=更新后的笔记", 1}, {"?q=repeATED", 2}, {"?q=%25", 0}, {"?view=all&q=真实选文", 2},
	} {
		filtered := readingData[page](t, req(http.MethodGet, "/api/v1/reading-entries"+check.query, ""), http.StatusOK)
		if filtered.Counts.Total == nil || *filtered.Counts.Total != check.want || len(filtered.Items) != check.want {
			t.Fatalf("%s got %d, counts %+v, want %d", check.query, len(filtered.Items), filtered.Counts, check.want)
		}
	}
	readingData[any](t, req(http.MethodGet, entries+"&q="+strings.Repeat("长", 501), ""), http.StatusBadRequest)
	for _, entry := range result.Items {
		if entry.Kind == "selection" && (entry.Selection.ID != annotation.ID || entry.Selection.Note != "更新后的笔记") {
			t.Fatalf("笔记和选区 ID 未保留: %+v", entry.Selection)
		}
	}
	if all := readingData[page](t, req(http.MethodGet, entries+"&view=all", ""), http.StatusOK); len(all.Items) != 4 {
		t.Fatalf("详情应额外含仅划线选段: %+v", all.Items)
	}
	if old := readingData[struct{ Items []store.ReadingAnnotation }](t, req(http.MethodGet, excerpts, ""), http.StatusOK); len(old.Items) != 0 {
		t.Fatalf("旧书摘只列已收藏选段: %+v", old)
	}
	reSaved := readingData[store.ReadingAnnotation](t, req(http.MethodPut, itemPath, `{"field":"saved","value":true}`), http.StatusOK)
	if reSaved.ID != annotation.ID {
		t.Fatalf("笔记保留的选段应能以同 ID 重新收藏: %+v", reSaved)
	}
	// 阶段 18 服务在最后一个标志撤销时直接执行这条 DELETE。
	if _, err := api.db.Exec(`DELETE FROM reading_annotations WHERE id = ?`, annotation.ID); err != nil {
		t.Fatalf("旧撤销 SQL: %v", err)
	}
	var saved, marked bool
	var note string
	if err := api.db.QueryRow(`SELECT saved,highlighted,note FROM reading_annotations WHERE id = ?`, annotation.ID).Scan(&saved, &marked, &note); err != nil || saved || marked || note != "更新后的笔记" {
		t.Fatalf("旧撤销须关闭状态并留下笔记: %t %t %q %v", saved, marked, note, err)
	}
	if old := readingData[struct{ Items []store.ReadingAnnotation }](t, req(http.MethodGet, excerpts, ""), http.StatusOK); len(old.Items) != 0 {
		t.Fatalf("旧服务撤销之后原书摘投影须消失: %+v", old)
	}
	readingData[any](t, req(http.MethodPut, fmt.Sprintf("%s/%d", annotations, onlyMarked.ID), `{"note":"随父书删除"}`), http.StatusOK)
	if _, err := api.db.Exec(`UPDATE book_files SET sha256 = ? WHERE book_id = ?`, strings.Repeat("f", 64), book); err != nil {
		t.Fatal(err)
	}
	readingData[any](t, req(http.MethodPut, chapterItem, `{"saved":true}`), http.StatusConflict)
	readingData[any](t, req(http.MethodPut, itemPath, `{"note":"不可写入旧原件"}`), http.StatusConflict)
	readingData[any](t, req(http.MethodPut, itemPath, `{"note":""}`), http.StatusOK)
	if _, err := api.db.Exec(`DELETE FROM books WHERE id = ?`, book); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := api.db.QueryRow(`SELECT (SELECT count(*) FROM reading_annotations) + (SELECT count(*) FROM reading_chapter_favorites) + (SELECT count(*) FROM reading_entry_order)`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("删除书籍应继续级联清理: %d %v", count, err)
	}
}

func TestReadingChapterValidatesCurrentEpubManifest(t *testing.T) {
	api := newReaderAPIEnv(t)
	book, version := api.insertBook("epub")
	resource := strings.Repeat("a", 32)
	manifest := epub.Manifest{SchemaVersion: 1, BookID: book, FileVersion: version, Format: "epub",
		ReadingCapabilities: epub.ReadingCapabilities{CanRead: true},
		TOC: []epub.TOCItem{{Title: "真实分组", Children: []epub.TOCItem{
			{Title: "重复标题", Href: "main.xhtml", ResourceID: resource, Fragment: "first"},
			{Title: "重复标题", Href: "main.xhtml", ResourceID: resource, Fragment: "second"},
			{Title: "资源开头", Href: "main.xhtml", ResourceID: resource},
		}}},
		FormatData: epub.FormatData{Spine: []epub.SpineItem{{Index: 0, ResourceID: resource, Href: "main.xhtml"}}}}
	data, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := api.store.UpsertBookManifest(t.Context(), store.BookManifest{BookID: book, FileVersion: version, Format: "epub", ManifestJSON: data}); err != nil {
		t.Fatal(err)
	}
	route := "/api/v1/books/" + book + "/chapter-favorites"
	put := func(path string) *httptest.ResponseRecorder {
		return api.request(http.MethodPut, route, fmt.Sprintf(`{"fileVersion":%q,"source":"epub-toc","path":%s,"saved":true}`, version, path), true, true, nil)
	}
	readingData[any](t, put(`[0]`), http.StatusBadRequest)
	readingData[any](t, put(`[0,3]`), http.StatusBadRequest)
	for index, anchor := range []string{`"first"`, `"second"`, "null"} {
		item := readingData[store.ChapterFavorite](t, put(fmt.Sprintf(`[0,%d]`, index)), http.StatusOK)
		if !strings.Contains(string(item.Locator), `"anchorId":`+anchor) || len(item.Titles) != 2 || item.Titles[0] != "真实分组" {
			t.Fatalf("应使用服务端原目录路径和章节锚点: %+v %s", item, item.Locator)
		}
	}
}

func TestReadingEntryPagingAndMixedCursors(t *testing.T) {
	api := newReaderAPIEnv(t)
	book, version := api.insertBook("pdf")
	seedReadingToolPageCount(t, api, book, 120)
	for page := 1; page <= 102; page++ {
		body := fmt.Sprintf(`{"fileVersion":%q,"source":"pdf-outline","path":[%d],"titles":["Section"],"locator":{"page":%d},"saved":true}`, version, page, page)
		readingData[store.ChapterFavorite](t, api.request(http.MethodPut, "/api/v1/books/"+book+"/chapter-favorites", body, true, true, nil), http.StatusOK)
	}
	type response struct {
		Counts *store.EntryCounts
		Items  []store.ReadingEntry
		Next   *string
		Books  []store.AnnotationBook
	}
	get := func(extra string) response {
		return readingData[response](t, api.request(http.MethodGet, "/api/v1/reading-entries?view=all&bookId="+book+"&q=section"+extra, "", true, true, nil), http.StatusOK)
	}
	if result := get("&tag=测试"); result.Counts == nil || result.Counts.Total != 0 || len(result.Items) != 0 || len(result.Books) != 0 {
		t.Fatal("incorrect tag filter")
	}
	if _, err := api.db.Exec("INSERT INTO book_tags(book_id,tag) VALUES(?,?)", book, "测试"); err != nil {
		t.Fatal(err)
	}
	first := get("&tag=测试")
	if first.Counts == nil || first.Counts.Total != 102 || first.Counts.Saved != 102 {
		t.Fatalf("counted only one page: %+v", first.Counts)
	}
	if len(first.Items) != 100 || first.Next == nil || len(first.Books) != 1 {
		t.Fatalf("unexpected first page: %d books %d next %v", len(first.Items), len(first.Books), first.Next)
	}
	cursorID := first.Items[99].Chapter.ID
	legacy := get(fmt.Sprintf("&before=%d:chapter", cursorID))
	if len(legacy.Items) != 2 || legacy.Items[0].Chapter.ID >= cursorID {
		t.Fatal("旧版游标未正确转换")
	}
	if _, err := api.db.Exec("DELETE FROM reading_chapter_favorites WHERE id=?", cursorID); err != nil {
		t.Fatal(err)
	}
	next := get("&before=" + *first.Next)
	if next.Counts != nil || len(next.Items) != 2 || next.Next != nil || len(next.Books) != 0 || next.Items[0].Chapter.ID != legacy.Items[0].Chapter.ID {
		t.Fatal("已删除游标记录导致后页错位")
	}
}

func TestReadingEntriesTenThousand(t *testing.T) {
	api := newReaderAPIEnv(t)
	book, version := api.insertBook("pdf")
	seedReadingToolPageCount(t, api, book, 10000)
	_, err := api.db.Exec(`WITH RECURSIVE pages(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM pages WHERE x<10000)
 INSERT INTO reading_chapter_favorites(book_id,file_version,source,node_path,titles,locator,saved,note)
 SELECT ?,?,'pdf-outline',json_array(x),json_array('章节 '||x),json_object('page',x),1,'摘录 '||x FROM pages`, book, version)
	if err != nil {
		t.Fatal(err)
	}
	type page struct {
		Items  []store.ReadingEntry
		Next   *string
		Counts *store.EntryCounts
	}
	cursor := ""
	for i := 0; i < 100; i++ {
		result := readingData[page](t, api.request("GET", "/api/v1/reading-entries?view=all&q=摘录"+cursor, "", true, false, nil), 200)
		if i == 0 {
			if result.Counts == nil || *result.Counts != (store.EntryCounts{Total: 10000, Notes: 10000, Saved: 10000}) {
				t.Fatalf("wrong aggregate for overlapping notes: %+v", result.Counts)
			}
		} else if result.Counts != nil {
			t.Fatalf("unexpected counts on page %d", i+1)
		}
		if len(result.Items) != 100 || (result.Next == nil) != (i == 99) {
			t.Fatalf("unexpected page %d", i)
		}
		for j, item := range result.Items {
			if item.Chapter.ID != int64(10000-i*100-j) {
				t.Fatal("incorrect result order")
			}
		}
		if result.Next != nil {
			cursor = "&before=" + *result.Next
		}
	}
}

func TestOfflineChapterCAS(t *testing.T) {
	api := newReaderAPIEnv(t)
	book, version := api.insertBook("pdf")
	seedReadingToolPageCount(t, api, book, 120)
	path := "/api/v1/books/" + book + "/chapter-favorites"
	body := fmt.Sprintf(`{"fileVersion":%q,"source":"pdf-outline","path":[0],"titles":["Section"],"locator":{"page":1},"expected":{"id":0,"saved":false,"note":""},"desired":{"saved":false,"note":"独立笔记"}}`, version)
	readingData[any](t, api.request("PUT", path, strings.Replace(body, `"saved":false,"note":"独立笔记"`, "", 1), true, true, nil), 400)
	created := readingData[store.ChapterFavorite](t, api.request("PUT", path, body, true, true, nil), 200)
	readingData[any](t, api.request("PUT", path, strings.Replace(body, "独立笔记", "过期", 1), true, true, nil), 409)
	items := api.request("GET", path+"?view=all", "", true, false, nil)
	if !strings.Contains(items.Body.String(), "独立笔记") {
		t.Fatal(items.Body.String())
	}
	update := strings.Replace(body, `"id":0,"saved":false,"note":""`, fmt.Sprintf(`"id":%d,"saved":false,"note":"独立笔记"`, created.ID), 1)
	update = strings.Replace(update, `"desired":{"saved":false,"note":"独立笔记"}`, `"desired":{"saved":true,"note":"更新笔记"}`, 1)
	readingData[store.ChapterFavorite](t, api.request("PUT", path, update, true, true, nil), 200)
	readingData[any](t, api.request("PUT", path, strings.Replace(update, "更新笔记", "过期笔记", 1), true, true, nil), 409)
	saved := api.request("GET", path+"?view=all", "", true, false, nil)
	if !strings.Contains(saved.Body.String(), "更新笔记") || !strings.Contains(saved.Body.String(), `"saved":true`) {
		t.Fatal(saved.Body.String())
	}

}
