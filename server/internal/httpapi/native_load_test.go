package httpapi

import (
	"encoding/binary"
	"fmt"
	"os"
	"runtime"
	"strings"
	"testing"
	"time"

	"iread/server/internal/reader/epub"
)

func largeReflowSample(format string) []byte {
	var data strings.Builder
	if format == "fb2" {
		data.WriteString("<FictionBook><body>")
	} else {
		data.WriteString("<html><body>")
	}
	for chapter := 1; chapter <= 100; chapter++ {
		if format == "fb2" {
			fmt.Fprintf(&data, "<section><title><p>航道%d</p></title>", chapter)
		} else {
			fmt.Fprintf(&data, "<h1>航道%d</h1>", chapter)
		}
		for i := 0; i < 600; i++ {
			fmt.Fprintf(&data, "<p>灯塔信号%03d-%03d。夏季的白帆经过海岸，港口的松林生长了新枝。山脊的云朵映在湖心，海鸟穿过石桥。</p>", chapter, i)
		}
		if format == "fb2" {
			data.WriteString("</section>")
		}
	}
	if format == "fb2" {
		return []byte(data.String() + "</body></FictionBook>")
	}
	content := data.String() + "</body></html>"
	n := (len(content) + 4095) / 4096
	start := 80 + (n+1)*8
	result := make([]byte, start+280+len(content))
	copy(result[60:], "BOOKMOBI")
	binary.BigEndian.PutUint16(result[76:], uint16(n+1))
	binary.BigEndian.PutUint32(result[78:], uint32(start))
	for i := 0; i < n; i++ {
		binary.BigEndian.PutUint32(result[86+8*i:], uint32(start+280+4096*i))
	}
	header := result[start:]
	binary.BigEndian.PutUint16(header, 1)
	binary.BigEndian.PutUint32(header[4:], uint32(len(content)))
	binary.BigEndian.PutUint16(header[8:], uint16(n))
	binary.BigEndian.PutUint16(header[10:], 4096)
	copy(header[16:], "MOBI")
	binary.BigEndian.PutUint32(header[20:], 264)
	binary.BigEndian.PutUint32(header[28:], 65001)
	binary.BigEndian.PutUint32(header[36:], 6)
	copy(header[280:], content)
	return result
}

func TestNativeBookFirstWindow(t *testing.T) {
	if os.Getenv("IREAD_NATIVE_LOAD") != "1" {
		t.Skip("需要显式启用大样本采集")
	}
	for _, format := range []string{"fb2", "mobi"} {
		t.Run(format, func(t *testing.T) {
			env, start := newRealIndexingTestEnv(t)
			start()
			data := largeReflowSample(format)
			stored := env.uploadReaderFile(t, "long."+format, data)
			if stored.BookID == nil || stored.TaskID == nil {
				t.Fatal("upload failed")
			}
			waitIndexReady(t, env, *stored.TaskID, *stored.BookID)
			path := "/api/v1/books/" + *stored.BookID
			var before, after runtime.MemStats
			runtime.GC()
			runtime.ReadMemStats(&before)
			now := time.Now()
			response := env.request("GET", path+"/manifest", "", "")
			manifest := readingData[epub.Manifest](t, response, 200)
			if len(manifest.FormatData.Spine) < 100 {
				t.Fatal("章节缺失")
			}
			resource := func(i int) string {
				return path + "/versions/" + manifest.FileVersion + "/resources/" + manifest.FormatData.Spine[i].ResourceID
			}
			first := env.request("GET", resource(0), "", "")
			elapsed := time.Since(now)
			runtime.ReadMemStats(&after)
			if !strings.Contains(first.Body.String(), "灯塔信号001-000") || first.Body.Len() > 128<<10 {
				t.Fatal("首章窗口无效")
			}
			t.Logf("original=%d manifest=%d first=%d chapters=%d elapsed=%s heapDelta=%d totalAllocDelta=%d", len(data), response.Body.Len(), first.Body.Len(), len(manifest.FormatData.Spine), elapsed, int64(after.HeapAlloc)-int64(before.HeapAlloc), after.TotalAlloc-before.TotalAlloc)
			last := env.request("GET", resource(len(manifest.FormatData.Spine)-1), "", "")
			if !strings.Contains(last.Body.String(), "灯塔信号100-599") {
				t.Fatal("尾章定位无效")
			}
		})
	}
}
