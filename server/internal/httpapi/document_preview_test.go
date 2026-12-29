package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"mime"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
	"unicode/utf16"

	"iread/server/internal/jobs"
	"iread/server/internal/library"
	"iread/server/internal/reader/document"
	"iread/server/internal/store"
)

type documentTestPreview struct {
	library.DocumentPreview
	ContentHref string `json:"contentHref"`
}

func TestDocumentTextWindows(t *testing.T) {
	env, start := newRealIndexingTestEnv(t)
	start()
	read := func(href, parameter string) document.TextWindow {
		t.Helper()
		response := env.request(http.MethodGet, href+"?"+parameter, "", "")
		var envelope struct{ Data document.TextWindow }
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &envelope) != nil || len(envelope.Data.Content) > 16<<10 {
			t.Fatalf("window %s status=%d bytes=%d", parameter, response.Code, response.Body.Len())
		}
		return envelope.Data
	}
	t.Run("million line windows", func(t *testing.T) {
		upload := env.uploadReaderFile(t, "million-lines.txt", []byte(strings.Repeat("测试\n", 1000000)+"结束"))
		waitIndexReady(t, env, *upload.TaskID, *upload.BookID)
		preview := getTestDocumentPreview(t, env, *upload.BookID)
		for _, line := range []int{1, 1000001, 499999, 1000001} {
			window := read(preview.ContentHref, "line="+strconv.Itoa(line))
			if window.FirstLine > line || window.LastLine < line || window.Lines != 1000001 || line == 1000001 && !strings.HasSuffix(window.Content, "结束") {
				t.Fatal("long text position")
			}
		}
	})
	t.Run("UTF-16 and long line", func(t *testing.T) {
		plain := "前一行\r\na" + strings.Repeat("双语😀", 9000) + "\r\n远处行\r\n" + strings.Repeat("x", 4000) + "\r\n"
		var encoded bytes.Buffer
		encoded.Write([]byte{0xff, 0xfe})
		if err := binary.Write(&encoded, binary.LittleEndian, utf16.Encode([]rune(plain))); err != nil {
			t.Fatal(err)
		}
		upload := env.uploadReaderFile(t, "large.txt", encoded.Bytes())
		waitIndexReady(t, env, *upload.TaskID, *upload.BookID)
		preview := getTestDocumentPreview(t, env, *upload.BookID)
		first := read(preview.ContentHref, "chunk=0")
		far := read(preview.ContentHref, "line=3")
		if first.Lines != 5 || first.Chunks < 3 || first.Content != "前一行\r\n" || !strings.Contains(far.Content, "远处行") || far.Chunk <= 1 {
			t.Fatalf("window spans: first (%d,%d,%d), far (%d,%d,%d)", first.FirstLine, first.LastLine, first.Chunks, far.FirstLine, far.LastLine, far.Chunk)
		}
		second := read(preview.ContentHref, "line=2")
		if second.FirstLine != 2 || second.LastLine != 2 || !strings.HasPrefix(second.Content, "a双语😀") {
			t.Fatal("long line was not divided at a valid character boundary")
		}
		line := env.request(http.MethodGet, preview.ContentHref+"?excerpt=2", "", "")
		var excerpt struct{ Data document.TextExcerpt }
		wantExcerpt := "a" + strings.Repeat("双语😀", 399) + "双语"
		if line.Code != http.StatusOK || json.Unmarshal(line.Body.Bytes(), &excerpt) != nil || !excerpt.Data.Clipped || excerpt.Data.Text != wantExcerpt {
			t.Fatalf("excerpt status=%d bytes=%d", line.Code, line.Body.Len())
		}
		exact := env.request(http.MethodGet, preview.ContentHref+"?excerpt=4", "", "")
		if exact.Code != http.StatusOK || json.Unmarshal(exact.Body.Bytes(), &excerpt) != nil || excerpt.Data.Clipped || len(excerpt.Data.Text) != 4000 {
			t.Fatalf("a line exactly 4000 bytes before CRLF was incorrectly clipped")
		}
		empty := env.request(http.MethodGet, preview.ContentHref+"?excerpt=5", "", "")
		if empty.Code != http.StatusOK || json.Unmarshal(empty.Body.Bytes(), &excerpt) != nil || excerpt.Data.Clipped || excerpt.Data.Text != "" {
			t.Fatal("empty final line did not retain its original location")
		}
		indexPath := filepath.Join(env.root, "cache", document.CacheKind, preview.BookID, preview.FileVersion, strconv.FormatInt(preview.IndexVersion, 10), "text-v1", "index")
		previousIndex, err := os.ReadFile(indexPath)
		if err != nil {
			t.Fatal(err)
		}
		badIndex := bytes.Clone(previousIndex)
		binary.LittleEndian.PutUint32(badIndex[4:8], 1<<24)
		if err := os.WriteFile(indexPath, badIndex, 0o600); err != nil {
			t.Fatal(err)
		}
		if rebuilt := read(preview.ContentHref, "chunk=0"); rebuilt != first {
			t.Fatal("same-size corrupted index did not rebuild to the original window")
		}
		assertDocumentAPIError(t, env.request(http.MethodGet, preview.ContentHref+"?line=100", "", ""), http.StatusBadRequest, "document_position_invalid")
		assertDocumentAPIError(t, env.request(http.MethodGet, preview.ContentHref+"?line=1&chunk=0", "", ""), http.StatusBadRequest, "invalid_request")
		anonymous := httptest.NewRecorder()
		env.handler.ServeHTTP(anonymous, httptest.NewRequest(http.MethodGet, preview.ContentHref+"?chunk=0", nil))
		assertDocumentAPIError(t, anonymous, http.StatusUnauthorized, "unauthenticated")
		stale := strings.Replace(preview.ContentHref, preview.FileVersion, strings.Repeat("f", 64), 1)
		assertDocumentAPIError(t, env.request(http.MethodGet, stale+"?line=1", "", ""), http.StatusConflict, "file_version_conflict")
		full := env.request(http.MethodGet, preview.ContentHref, "", "")
		if full.Code != http.StatusOK || full.Body.String() != plain {
			t.Fatal("the existing UTF-8 full preview changed")
		}
		assertDocumentDownload(t, env, *upload.BookID, "txt", preview.FileVersion, encoded.Bytes())
	})
	t.Run("Markdown structure and safety", func(t *testing.T) {
		var source strings.Builder
		source.WriteString("# Heading\n\n[reference][last] &nbsp; [unsafe](javascript:alert) ![image](https://example.test/image.png)\n\n| column |\n| --- |\n| value |\n\n<script>neverRun()</script>\n\n```text\n")
		for index := range 500 {
			source.WriteString("code-" + strconv.Itoa(index) + ": " + strings.Repeat("<>&世界", 12) + "\n")
		}
		source.WriteString("```\n\n[last]: https://example.test/authorized\n")
		upload := env.uploadReaderFile(t, "large.markdown", []byte(source.String()))
		waitIndexReady(t, env, *upload.TaskID, *upload.BookID)
		preview := getTestDocumentPreview(t, env, *upload.BookID)
		first := read(preview.ContentHref, "chunk=0")
		far := read(preview.ContentHref, "line=341")
		for _, expected := range []string{`<h1 data-source-first-line="1"`, `<table`, `<tr data-source-first-line="7"`, `href="https://example.test/authorized"`} {
			if !strings.Contains(first.Content, expected) {
				t.Errorf("initial window missing %s", expected)
			}
		}
		for _, unsafe := range []string{"<img", "<script", "javascript:", "neverRun()"} {
			if strings.Contains(first.Content, unsafe) {
				t.Errorf("unsafe content escaped the preview boundary: %s", unsafe)
			}
		}
		if far.Chunk == 0 || far.FirstLine > 341 || far.LastLine < 341 || !strings.Contains(far.Content, "<pre") ||
			!strings.Contains(far.Content, "code-329:") || !strings.Contains(far.Content, "&lt;&gt;&amp;世界") {
			t.Errorf("large code window did not contain expected source: chunk %d, lines %d–%d", far.Chunk, far.FirstLine, far.LastLine)
		}
	})
}

func getTestDocumentPreview(t *testing.T, env *testEnv, bookID string) documentTestPreview {
	t.Helper()
	recorder := env.request(http.MethodGet, "/api/v1/books/"+bookID+"/document-preview", "", "")
	var response struct {
		Data documentTestPreview `json:"data"`
	}
	if recorder.Code != http.StatusOK || json.Unmarshal(recorder.Body.Bytes(), &response) != nil || response.Data.ContentHref == "" {
		t.Fatalf("preview response = %d %s", recorder.Code, recorder.Body)
	}
	return response.Data
}

func assertDocumentDownload(t *testing.T, env *testEnv, bookID, suffix, sourceSHA string, source []byte) {
	t.Helper()
	response := env.request(http.MethodGet, "/api/v1/books/"+bookID+"/download", "", "")
	disposition, params, err := mime.ParseMediaType(response.Header().Get("Content-Disposition"))
	if response.Code != http.StatusOK || disposition != "attachment" || err != nil ||
		!strings.HasSuffix(params["filename"], "."+suffix) || response.Header().Get("ETag") != `"`+sourceSHA+`"` ||
		!bytes.Equal(response.Body.Bytes(), source) {
		t.Fatalf("download response = %d %v, bytes=%d", response.Code, response.Header(), response.Body.Len())
	}
}

func documentTestDigest(contents []byte) string {
	sum := sha256.Sum256(contents)
	return hex.EncodeToString(sum[:])
}

func assertDocumentAPIError(t *testing.T, recorder *httptest.ResponseRecorder, status int, code string) {
	t.Helper()
	if recorder.Code != status || decodeAPIError(t, recorder).Error.Code != code {
		t.Fatalf("preview error = %d %s, want %d %s", recorder.Code, recorder.Body, status, code)
	}
}

func TestDocumentTextPreviewAndVersionGuard(t *testing.T) {
	env, start := newRealIndexingTestEnv(t)
	start()
	for _, sample := range []struct{ suffix, format, kind, contents string }{
		{"md", "md", "markdown", "# 标题\n\n| 样例 |\n| --- |\n| 表格 |\n\n```sh\necho sample\n```\n"},
		{"markdown", "md", "markdown", "## 别名样本\n\nMarkdown 别名"},
		{"txt", "txt", "text", "纯文本样本\n<b>保持原样</b>\n  缩进"},
	} {
		t.Run(sample.suffix, func(t *testing.T) {
			original := []byte(sample.contents)
			fileVersion := documentTestDigest(original)
			stored := env.uploadReaderFile(t, "文档样本."+sample.suffix, original)
			bookID := *stored.BookID
			detail := waitIndexReady(t, env, *stored.TaskID, bookID)
			caps, _ := detail["readingCapabilities"].(map[string]any)
			if detail["format"] != sample.format || detail["extension"] != sample.suffix || caps["canPreview"] != true || caps["canRead"] != false {
				t.Fatalf("book capability = %+v", detail)
			}
			preview := getTestDocumentPreview(t, env, bookID)
			if preview.Kind != sample.kind || preview.FileVersion != fileVersion || preview.PreviewVersion != "" {
				t.Fatalf("text preview = %+v", preview)
			}
			response := env.request(http.MethodGet, preview.ContentHref, "", "")
			if response.Code != http.StatusOK || response.Header().Get("Content-Type") != "text/plain; charset=utf-8" ||
				response.Header().Get("X-Content-Type-Options") != "nosniff" || response.Body.String() != sample.contents {
				t.Fatalf("text response = %d %v %q", response.Code, response.Header(), response.Body)
			}
			for _, target := range []string{"/api/v1/books/" + bookID + "/document-preview", preview.ContentHref} {
				anonymous := httptest.NewRecorder()
				env.handler.ServeHTTP(anonymous, httptest.NewRequest(http.MethodGet, target, nil))
				assertDocumentAPIError(t, anonymous, http.StatusUnauthorized, "unauthenticated")
			}
			stale := strings.Replace(preview.ContentHref, fileVersion, strings.Repeat("f", 64), 1)
			assertDocumentAPIError(t, env.request(http.MethodGet, stale, "", ""), http.StatusConflict, "file_version_conflict")
			assertDocumentDownload(t, env, bookID, sample.suffix, fileVersion, original)
		})
	}
	for _, filter := range []string{"md", "markdown"} {
		response := env.request(http.MethodGet, "/api/v1/books?format="+filter, "", "")
		var list struct {
			Data []bookDTO `json:"data"`
		}
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &list) != nil || len(list.Data) != 2 {
			t.Fatalf("%s filter = %d %s", filter, response.Code, response.Body)
		}
	}
}

// writerDocumentSamples produces real Chinese Writer files without committing fixture binaries.
func writerDocumentSamples(t *testing.T, tool string) map[string][]byte {
	t.Helper()
	dir := t.TempDir()
	source := filepath.Join(dir, "sample.txt")
	if err := os.WriteFile(source, []byte("文档在线阅览样本\nOffice Preview Sample\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	profile := url.URL{Scheme: "file", Path: filepath.ToSlash(filepath.Join(dir, "profile"))}
	samples := make(map[string][]byte)
	for _, output := range []struct{ ext, filter string }{
		{"docx", "Office Open XML Text"}, {"doc", "MS Word 97"}, {"rtf", "Rich Text Format"}, {"odt", "writer8"},
	} {
		ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
		result, err := exec.CommandContext(ctx, tool, "-env:UserInstallation="+profile.String(), "--headless",
			"--infilter=Text (encoded):UTF8,LF,,en-US", "--convert-to", output.ext+":"+output.filter, "--outdir", dir, source).CombinedOutput()
		cancel()
		if err != nil {
			t.Fatalf("generate %s: %v %s", output.ext, err, result)
		}
		data, err := os.ReadFile(filepath.Join(dir, "sample."+output.ext))
		if err != nil {
			t.Fatalf("read generated %s: %v %s", output.ext, err, result)
		}
		samples[output.ext] = data
	}
	return samples
}

func TestDocumentOfficePreviewRetryAndCacheRebuild(t *testing.T) {
	tool, err := exec.LookPath("soffice")
	if err != nil {
		t.Skip("real fixture verification requires LibreOffice Writer")
	}
	samples := writerDocumentSamples(t, tool)
	env, start := newRealIndexingTestEnv(t)
	start()
	originalPath := os.Getenv("PATH")
	t.Setenv("PATH", t.TempDir())
	first := env.uploadReaderFile(t, "中文样本.docx", samples["docx"])
	bookID, taskID := *first.BookID, *first.TaskID
	previewURL := "/api/v1/books/" + bookID + "/document-preview"
	task := waitCacheTask(t, env, taskID, store.TaskStateFailed)
	if task.ErrorCode == nil || *task.ErrorCode != "document_writer_unavailable" || !task.ErrorRetryable {
		t.Fatalf("writer absence task = %+v", task)
	}
	assertDocumentAPIError(t, env.request(http.MethodGet, previewURL, "", ""), http.StatusConflict, "document_preview_failed")
	assertDocumentDownload(t, env, bookID, "docx", documentTestDigest(samples["docx"]), samples["docx"])

	t.Setenv("PATH", originalPath)
	retryURL := "/api/v1/tasks/" + taskID + "/retry"
	requestBody := `{"baseRevision":"` + strconv.FormatInt(task.Revision, 10) + `"}`
	if status := env.do(http.MethodPost, retryURL, requestBody, "application/json", func(request *http.Request) {
		request.Header.Del(csrfHeaderName)
	}).Code; status != http.StatusForbidden {
		t.Fatalf("document retry without CSRF = %d", status)
	}
	if response := env.request(http.MethodPost, retryURL, requestBody, "application/json"); response.Code != http.StatusAccepted {
		t.Fatalf("document retry = %d %s", response.Code, response.Body)
	}
	waitIndexReady(t, env, taskID, bookID)
	firstPreview := getTestDocumentPreview(t, env, bookID)
	assertDocumentOnlyUsage := func(entries, minimumBytes int64) {
		t.Helper()
		response := env.request(http.MethodGet, "/api/v1/cache/usage", "", "")
		if response.Code != http.StatusOK {
			t.Fatalf("document cache usage = %d %s", response.Code, response.Body)
		}
		usage := decodeData[cacheUsageDTO](t, response)
		if usage.Entries != entries || usage.DerivedBytes < minimumBytes || (entries == 0 && usage.DerivedBytes != 0) {
			t.Fatalf("document cache totals = %+v", usage)
		}
		requireCacheKind(t, usage, document.CacheKind, usage.DerivedBytes, entries)
		requireCacheKind(t, usage, jobs.CacheKindCovers, 0, 0)
		requireCacheKind(t, usage, jobs.CacheKindComic, 0, 0)
	}
	assertDocumentOnlyUsage(2, firstPreview.ByteSize+1)
	for _, extension := range []string{"docx", "doc", "rtf", "odt"} {
		t.Run(extension, func(t *testing.T) {
			id := bookID
			original := samples[extension]
			if extension != "docx" {
				upload := env.uploadReaderFile(t, "中文样本."+extension, original)
				id = *upload.BookID
				waitIndexReady(t, env, *upload.TaskID, id)
			}
			preview := getTestDocumentPreview(t, env, id)
			if preview.Kind != "pdf" || preview.FileVersion != documentTestDigest(original) || preview.PreviewVersion == "" || preview.PageCount != 1 {
				t.Fatalf("Writer preview = %+v", preview)
			}
			rangeResult := env.do(http.MethodGet, preview.ContentHref, "", "", func(request *http.Request) {
				request.Header.Set("Range", "bytes=0-7")
			})
			if rangeResult.Code != http.StatusPartialContent || !strings.HasPrefix(rangeResult.Body.String(), "%PDF-") ||
				rangeResult.Header().Get("Content-Type") != "application/pdf" || rangeResult.Header().Get("ETag") != `"`+preview.PreviewVersion+`"` {
				t.Fatalf("range = %d %v %q", rangeResult.Code, rangeResult.Header(), rangeResult.Body)
			}
			pdf := env.request(http.MethodGet, preview.ContentHref, "", "")
			if int64(pdf.Body.Len()) != preview.ByteSize || documentTestDigest(pdf.Body.Bytes()) != preview.PreviewVersion {
				t.Fatalf("preview bytes and advertised identity differ: %d", pdf.Body.Len())
			}
			if textTool, err := exec.LookPath("pdftotext"); err == nil {
				cmd := exec.CommandContext(t.Context(), textTool, "-", "-")
				cmd.Stdin = bytes.NewReader(pdf.Body.Bytes())
				text, err := cmd.Output()
				if err != nil || !bytes.Contains(text, []byte("文档在线阅览样本")) {
					t.Fatalf("Writer lost Chinese content: %q %v", text, err)
				}
			}
			assertDocumentDownload(t, env, id, extension, preview.FileVersion, original)
		})
	}
	cleared := env.request(http.MethodPost, "/api/v1/cache/clear", `{"scope":"reading-derived"}`, "application/json")
	waitCacheTask(t, env, decodeDocumentTaskID(t, cleared), store.TaskStateSucceeded)
	assertDocumentOnlyUsage(0, 0)
	assertDocumentAPIError(t, env.request(http.MethodGet, previewURL, "", ""), http.StatusConflict, "document_preview_missing")
	rename := env.request(http.MethodPatch, "/api/v1/books/"+bookID, `{"title":"Office 100% 样本"}`, "application/json")
	if rename.Code != http.StatusOK {
		t.Fatalf("document rename = %d %s", rename.Code, rename.Body)
	}
	assertDocumentDownload(t, env, bookID, "docx", firstPreview.FileVersion, samples["docx"])
	rebuilt := env.request(http.MethodPost, "/api/v1/books/"+bookID+"/reindex", `{}`, "application/json")
	waitIndexReady(t, env, decodeDocumentTaskID(t, rebuilt), bookID)
	newPreview := getTestDocumentPreview(t, env, bookID)
	if newPreview.IndexVersion != firstPreview.IndexVersion+1 || newPreview.FileVersion != firstPreview.FileVersion {
		t.Fatalf("rebuilt preview = %+v, previous=%+v", newPreview, firstPreview)
	}
	assertDocumentOnlyUsage(2, newPreview.ByteSize+1)
}

func decodeDocumentTaskID(t *testing.T, response *httptest.ResponseRecorder) string {
	t.Helper()
	var data struct {
		Data reindexTaskDTO `json:"data"`
	}
	if response.Code != http.StatusAccepted || json.Unmarshal(response.Body.Bytes(), &data) != nil || data.Data.TaskID == "" {
		t.Fatalf("task creation = %d %s", response.Code, response.Body)
	}
	return data.Data.TaskID
}

func TestDocumentPositionConflict(t *testing.T) {
	env, start := newRealIndexingTestEnv(t)
	start()
	upload := env.uploadReaderFile(t, "reading.txt", []byte("标题\n正文\n结束"))
	waitIndexReady(t, env, *upload.TaskID, *upload.BookID)
	book := *upload.BookID
	preview := getTestDocumentPreview(t, env, book)
	if preview.Position != nil || preview.Revision != 0 {
		t.Fatal("unexpected existing position")
	}
	put := func(base, line, status int) {
		body := `{"fileVersion":"` + preview.FileVersion + `","baseRevision":` + strconv.Itoa(base) + `,"position":{"kind":"line","line":` + strconv.Itoa(line) + `,"chunk":0,"offset":0.5}}`
		readingData[any](t, env.request(http.MethodPut, "/api/v1/books/"+book+"/document-position", body, "application/json"), status)
	}
	put(1, 1, 409)
	put(0, 2, 200)
	put(0, 2, 200)
	put(0, 1, 409)
	put(1, 4, 400)
	current := getTestDocumentPreview(t, env, book)
	if current.Position == nil || current.Position.Line == nil || *current.Position.Line != 2 || current.Revision != 1 {
		t.Fatalf("bad current position %+v", current)
	}
	put(1, 3, 200)
	current = getTestDocumentPreview(t, env, book)
	if current.Position == nil || *current.Position.Line != 3 || current.Revision != 2 {
		t.Fatal("revision did not advance")
	}
	target := "/api/v1/books/" + book + "/reading-reset"
	type reset struct {
		BaseRevision     string
		CanUndo, Cleared bool
	}
	state := readingData[reset](t, env.request("GET", target, "", ""), 200)
	apply := func(action string) {
		body := `{"action":"` + action + `","fileVersion":"` + preview.FileVersion + `","baseRevision":"` + state.BaseRevision + `"}`
		state = readingData[reset](t, env.request("POST", target, body, "application/json"), 200)
	}
	apply("reset")
	cleared := getTestDocumentPreview(t, env, book)
	if !state.CanUndo || !state.Cleared || cleared.Position != nil || cleared.Revision != 3 {
		t.Fatalf("reset: %+v %+v", state, cleared)
	}
	put(2, 1, 409)
	apply("undo")
	restored := getTestDocumentPreview(t, env, book)
	if restored.Position == nil || *restored.Position.Line != 3 || restored.Revision != 4 {
		t.Fatal("document undo")
	}
	apply("unread")
	put(5, 2, 200)
	if readingData[reset](t, env.request("GET", target, "", ""), 200).CanUndo {
		t.Fatal("undo stale progress")
	}
}
