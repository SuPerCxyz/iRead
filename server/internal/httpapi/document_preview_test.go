package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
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

	"iread/server/internal/jobs"
	"iread/server/internal/library"
	"iread/server/internal/reader/document"
	"iread/server/internal/store"
)

type documentTestPreview struct {
	library.DocumentPreview
	ContentHref string `json:"contentHref"`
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
