package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"iread/server/internal/store"
)

func TestReadingCoverageRejectsWrongFixedPageCount(t *testing.T) {
	api := newReaderAPIEnv(t)
	bookID, version := api.insertBook("cbz")
	seedReadingToolPageCount(t, api, bookID, 4)
	target := "/api/v1/books/" + bookID + "/reading-coverage"

	bad := fmt.Sprintf(`{"fileVersion":%q,"total":6,"ranges":[[5,5]]}`, version)
	response := api.request(http.MethodPut, target, bad, true, true, nil)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("错误页数返回 %d，响应 %s", response.Code, response.Body)
	}
	for _, page := range []int{1, 4} {
		valid := fmt.Sprintf(`{"fileVersion":%q,"total":4,"ranges":[[%d,%d]]}`, version, page, page)
		response = api.request(http.MethodPut, target, valid, true, true, nil)
		if response.Code != http.StatusOK {
			t.Fatalf("合法页码 %d 保存失败 %d，响应 %s", page, response.Code, response.Body)
		}
	}

	response = api.request(http.MethodGet, target, "", true, false, nil)
	var envelope struct {
		Data store.ReadingCoverage
	}
	if err := json.Unmarshal(response.Body.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	got := envelope.Data
	if got.Total != 4 || len(got.Ranges) != 2 || got.Ranges[0] != (store.ReadingRange{1, 1}) || got.Ranges[1] != (store.ReadingRange{4, 4}) {
		t.Fatalf("阅读分布应保留中间空白，结果 %+v", got)
	}
}

func TestReadingAnnotationsRejectOutOfRangePDFPages(t *testing.T) {
	api := newReaderAPIEnv(t)
	bookID, version := api.insertBook("pdf")
	seedReadingToolPageCount(t, api, bookID, 60)
	target := "/api/v1/books/" + bookID + "/annotations"

	selection := func(page, rectangle int) string {
		return fmt.Sprintf(`{"fileVersion":%q,"locatorType":"pdf-page","locatorPayload":{"locatorVersion":1,"page":%d,"pageOffset":0},
			"rects":[{"page":%d,"left":10,"bottom":10,"right":30,"top":20},{"page":%d,"left":4,"bottom":3,"right":40,"top":20}],
			"quote":"选中文本","field":"highlighted","value":true}`, version, page, page, rectangle)
	}
	for _, body := range []string{selection(999, 999), selection(60, 61)} {
		response := api.request(http.MethodPut, target, body, true, true, nil)
		if response.Code != http.StatusBadRequest {
			t.Fatalf("越界页返回 %d，响应 %s", response.Code, response.Body)
		}
	}
	response := api.request(http.MethodPut, target, selection(59, 60), true, true, nil)
	if response.Code != http.StatusOK {
		t.Fatalf("合法跨页选区保存失败 %d，响应 %s", response.Code, response.Body)
	}

	response = api.request(http.MethodGet, target, "", true, false, nil)
	var envelope struct {
		Data struct {
			Items []store.ReadingAnnotation
		}
	}
	if err := json.Unmarshal(response.Body.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	if len(envelope.Data.Items) != 1 || !envelope.Data.Items[0].Highlighted {
		t.Fatalf("应只留下合法高亮，结果 %+v", envelope.Data.Items)
	}
}

func seedReadingToolPageCount(t *testing.T, api *readerAPIEnv, bookID string, pages int) {
	t.Helper()
	_, err := api.db.Exec(`INSERT INTO book_metadata (book_id, page_count, extraction_status, updated_at)
		VALUES (?, ?, 'ok', ?)`, bookID, pages, time.Now().UTC().Format(time.RFC3339Nano))
	if err != nil {
		t.Fatal(err)
	}
}

func TestAnnotationCompareAndSet(t *testing.T) {
	api := newReaderAPIEnv(t)
	id, version := api.insertBook("pdf")
	seedReadingToolPageCount(t, api, id, 3)
	target := "/api/v1/books/" + id + "/annotations"
	put := func(oldID int64, before, after string, code int) *store.ReadingAnnotation {
		body := fmt.Sprintf(`{"fileVersion":%q,"locatorType":"pdf-page","locatorPayload":{"locatorVersion":1,"page":1,"pageOffset":0},"rects":[{"page":1,"left":1,"bottom":3,"right":4,"top":6}],"quote":"原文","expected":{"id":%d,"highlighted":false,"saved":false,"note":%q},"desired":{"highlighted":false,"saved":false,"note":%q}}`, version, oldID, before, after)
		res := api.request(http.MethodPut, target, body, true, true, nil)
		if res.Code != code {
			t.Fatalf("%d %s", res.Code, res.Body)
		}
		if code != 200 {
			return nil
		}
		return readingData[*store.ReadingAnnotation](t, res, 200)
	}
	first := put(0, "", "本机", 200)
	put(0, "", "其他", 409)
	put(first.ID, "旧", "新", 409)
	second := put(first.ID, "本机", "合并", 200)
	if second.Note != "合并" || second.ID != first.ID {
		t.Fatal("expected merged note")
	}
	if put(first.ID, "合并", "", 200) != nil {
		t.Fatal("expected delete")
	}
	put(first.ID, "合并", "重新添加", 409)
}
