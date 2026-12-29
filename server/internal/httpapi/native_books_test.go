package httpapi

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"iread/server/internal/reader/epub"
)

func palmBookFixture(version, compression uint16, protected bool) []byte {
	content := []byte(`<html><head><title>测试</title></head><body><h1>Chapter</h1><script>unsafe()</script><p>Sample body</p></body></html>`)
	pdb := make([]byte, 96)
	copy(pdb[60:], "BOOKMOBI")
	binary.BigEndian.PutUint16(pdb[76:], 2)
	binary.BigEndian.PutUint32(pdb[78:], 96)
	binary.BigEndian.PutUint32(pdb[86:], 96+280)
	h := make([]byte, 280)
	binary.BigEndian.PutUint16(h, compression)
	binary.BigEndian.PutUint32(h[4:], uint32(len(content)))
	binary.BigEndian.PutUint16(h[8:], 1)
	binary.BigEndian.PutUint16(h[10:], 4096)
	if protected {
		binary.BigEndian.PutUint16(h[12:], 2)
	}
	copy(h[16:], "MOBI")
	binary.BigEndian.PutUint32(h[20:], 264)
	binary.BigEndian.PutUint32(h[28:], 65001)
	binary.BigEndian.PutUint32(h[36:], uint32(version))
	if compression == 2 {
		var encoded []byte
		for len(content) > 0 {
			n := min(8, len(content))
			encoded = append(encoded, byte(n))
			encoded = append(encoded, content[:n]...)
			content = content[n:]
		}
		content = encoded
	}
	return append(append(pdb, h...), content...)
}

func TestNativeBooksUploadIndexRead(t *testing.T) {
	env, start := newRealIndexingTestEnv(t)
	start()
	fb := []byte(`<?xml version="1.0" encoding="UTF-8"?><FictionBook><description><title-info><book-title>测试</book-title></title-info></description><body><section><title><p>Chapter</p></title><p>Sample body</p></section></body></FictionBook>`)
	var compressed bytes.Buffer
	z := zip.NewWriter(&compressed)
	entry, err := z.Create("novel.fb2")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := entry.Write(fb); err != nil {
		t.Fatal(err)
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	for ext, data := range map[string][]byte{"fb2": fb, "fb2.zip": compressed.Bytes(), "mobi": palmBookFixture(6, 2, false), "azw3": palmBookFixture(8, 1, false)} {
		t.Run(ext, func(t *testing.T) {
			stored := env.uploadReaderFile(t, "sample."+ext, data)
			if stored.BookID == nil || stored.TaskID == nil {
				t.Fatalf("upload %+v", stored)
			}
			book := *stored.BookID
			detail := waitIndexReady(t, env, *stored.TaskID, book)
			if detail["format"] != ext {
				t.Fatalf("format %v", detail["format"])
			}
			path := "/api/v1/books/" + book
			manifest := readingData[epub.Manifest](t, env.request("GET", path+"/manifest", "", ""), 200)
			if manifest.Format != "epub" || len(manifest.FormatData.Spine) == 0 {
				t.Fatal("manifest missing spine")
			}
			locator := fmt.Sprintf(`{"locatorVersion":1,"spineIndex":0,"resourceId":%q,"href":%q,"cfi":"epubcfi(/6/2!/4/2/2:0)","chapterProgress":0.42,"textQuote":{"exact":"Sample body","prefix":"","suffix":""}}`, manifest.FormatData.Spine[0].ResourceID, manifest.FormatData.Spine[0].Href)
			progress := fmt.Sprintf(`{"schemaVersion":1,"fileVersion":%q,"baseRevision":"0","clientMutationId":"sample","format":"epub","locatorType":"epub-cfi","locatorPayload":%s,"progressPercent":42}`, manifest.FileVersion, locator)
			readingData[any](t, env.request("PUT", path+"/progress", progress, "application/json"), 200)
			if !strings.Contains(env.request("GET", path+"/progress", "", "").Body.String(), "epubcfi(") {
				t.Fatal("续读定位未保存")
			}
			if result := env.request("GET", path+"/chapter-favorites?view=all", "", ""); result.Code != 200 {
				t.Fatalf("chapter lookup %d", result.Code)
			}
			resource := env.request("GET", path+"/versions/"+manifest.FileVersion+"/resources/"+manifest.FormatData.Spine[0].ResourceID, "", "")
			if resource.Code != 200 || !strings.Contains(resource.Body.String(), "Sample body") || strings.Contains(resource.Body.String(), "unsafe") {
				t.Fatalf("resource %d %s", resource.Code, resource.Body.String())
			}
			original := env.request("GET", path+"/download", "", "")
			if original.Code != 200 || !bytes.Equal(original.Body.Bytes(), data) {
				t.Fatal("original mismatch")
			}
			list := env.request("GET", "/api/v1/books?format="+ext, "", "")
			if list.Code != 200 || !strings.Contains(list.Body.String(), book) {
				t.Fatalf("filtered library %d %s", list.Code, list.Body.String())
			}
		})
	}
	readingData[any](t, env.request("POST", "/api/v1/uploads", `{"clientUploadId":"too-large-fb2","fileName":"over.fb2.zip","byteSize":67108865}`, "application/json"), 413)
	protected := palmBookFixture(6, 1, true)
	body := fmt.Sprintf(`{"clientUploadId":"protected-mobi-1234","fileName":"protected.mobi","byteSize":%d}`, len(protected))
	intent := readingData[uploadDTO](t, env.request("POST", "/api/v1/uploads", body, "application/json"), 201)
	blocked := env.request("PUT", "/api/v1/uploads/"+intent.UploadID+"/content", string(protected), "application/octet-stream")
	if blocked.Code != 422 || !strings.Contains(blocked.Body.String(), "encrypted_archive") {
		t.Fatalf("protected %d %s", blocked.Code, blocked.Body.String())
	}
}

// 独立格式工具生成的多章中文图文样本，生成步骤见 docs/verification.md。
func TestNativeCalibreSamples(t *testing.T) {
	dir := os.Getenv("IREAD_NATIVE_FIXTURES")
	if dir == "" {
		t.Skip("未提供隔离 Calibre 样本目录")
	}
	chapters := 8
	if os.Getenv("IREAD_NATIVE_LARGE") == "1" {
		chapters = 128
	}
	env, start := newRealIndexingTestEnv(t)
	start()
	for _, ext := range []string{"fb2", "fb2.zip", "mobi", "azw3"} {
		t.Run(ext, func(t *testing.T) {
			name := "sample." + ext
			data, err := os.ReadFile(filepath.Join(dir, name))
			if err != nil {
				t.Fatal(err)
			}
			upload := env.uploadReaderFile(t, name, data)
			if upload.BookID == nil || upload.TaskID == nil {
				t.Fatal("未入库")
			}
			id := *upload.BookID
			waitIndexReady(t, env, *upload.TaskID, id)
			path := "/api/v1/books/" + id
			var before, after runtime.MemStats
			runtime.GC()
			runtime.ReadMemStats(&before)
			now := time.Now()
			response := env.request("GET", path+"/manifest", "", "")
			manifest := readingData[epub.Manifest](t, response, 200)
			manifestBytes := response.Body.Len()
			measured := false
			prefix := path + "/versions/" + manifest.FileVersion + "/resources/"
			var content strings.Builder
			var images int
			for _, chapter := range manifest.FormatData.Spine {
				response := env.request("GET", prefix+chapter.ResourceID, "", "")
				if response.Code != 200 {
					t.Fatalf("chapter %d status %d", chapter.Index, response.Code)
				}
				if !measured && bytes.Contains(response.Body.Bytes(), []byte("起航1")) {
					elapsed := time.Since(now)
					runtime.ReadMemStats(&after)
					t.Logf("manifest=%d textWindow=%d sections=%d elapsed=%s heapDelta=%d totalAllocDelta=%d", manifestBytes, content.Len()+response.Body.Len(), chapter.Index+1, elapsed, int64(after.HeapAlloc)-int64(before.HeapAlloc), after.TotalAlloc-before.TotalAlloc)
					measured = true
				}
				content.WriteString(response.Body.String())
			}
			for rid, res := range manifest.FormatData.Resources {
				if res.Kind == "image" && strings.Contains(content.String(), res.Href) {
					pic := env.request("GET", prefix+rid, "", "")
					if pic.Code != 200 || pic.Body.Len() < 32 {
						t.Fatal("missing image")
					}
					images++
				}
			}
			t.Logf("source=%d chapters=%d images=%d utf8Bytes=%d", len(data), len(manifest.FormatData.Spine), images, content.Len())
			if !measured || images == 0 || len(manifest.FormatData.Spine) < chapters {
				t.Error("缺少图片或章节")
			}
			prev := -1
			for chapter := 1; chapter <= chapters; chapter++ {
				for _, marker := range []string{fmt.Sprintf("起航%d", chapter), fmt.Sprintf("航行编号%02d-0219", chapter), fmt.Sprintf("抵达%d", chapter)} {
					index := strings.Index(content.String(), marker)
					if index <= prev {
						t.Fatalf("缺少正文或章节乱序 %q; 前 300 字节 %q", marker, content.String()[:min(300, content.Len())])
					}
					prev = index
				}
			}
			original := env.request("GET", path+"/download", "", "")
			if original.Code != 200 || !bytes.Equal(original.Body.Bytes(), data) {
				t.Fatal("原件已改变")
			}
		})
	}
}
