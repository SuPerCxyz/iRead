package jobs

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"iread/server/internal/store"
)

// requirePDFTools 在 pdftoppm 缺失时跳过并说明原因。
func requirePDFTools(t *testing.T) {
	t.Helper()
	if _, err := exec.LookPath("pdftoppm"); err != nil {
		t.Skip("本机缺少 pdftoppm（poppler-utils），跳过 PDF 封面渲染测试")
	}
}

// buildPDFWithImage 生成包含一页真实图片内容的 PDF，使 pdftoppm 能渲染出非空
// 首屏；纯文本 PDF 也能渲染，但真实图片更容易校验封面尺寸与 JPEG 输出。
func buildPDFWithImage(t *testing.T, width, height int) []byte {
	t.Helper()
	imageData := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			imageData.Set(x, y, color.RGBA{R: uint8(x * 255 / maxInt(width, 1)), G: uint8(y * 255 / maxInt(height, 1)), B: 120, A: 255})
		}
	}
	var jpegData bytes.Buffer
	if err := jpeg.Encode(&jpegData, imageData, &jpeg.Options{Quality: 85}); err != nil {
		t.Fatal(err)
	}
	content := fmt.Sprintf("q %d 0 0 %d 0 0 cm /Im1 Do Q", width, height)
	objects := []string{
		`<< /Type /Catalog /Pages 2 0 R >>`,
		`<< /Type /Pages /Kids [3 0 R] /Count 1 >>`,
		fmt.Sprintf(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %d %d] /Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>`, width, height),
		fmt.Sprintf("<< /Length %d >>\nstream\n%s\nendstream", len(content), content),
		fmt.Sprintf("<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length %d >>\nstream\n", width, height, jpegData.Len()),
	}
	// 图片对象需要二进制流，单独拼接，避免 renderPDF 的字符串处理破坏字节。
	buffer := []byte("%PDF-1.4\n")
	offsets := make([]int, len(objects)+1)
	for index, object := range objects {
		offsets[index+1] = len(buffer)
		if index == len(objects)-1 {
			buffer = append(buffer, []byte(fmt.Sprintf("%d 0 obj\n%s", index+1, object))...)
			buffer = append(buffer, jpegData.Bytes()...)
			buffer = append(buffer, []byte("\nendstream\nendobj\n")...)
			continue
		}
		buffer = append(buffer, []byte(fmt.Sprintf("%d 0 obj\n%s\nendobj\n", index+1, object))...)
	}
	xrefOffset := len(buffer)
	buffer = append(buffer, []byte(fmt.Sprintf("xref\n0 %d\n", len(objects)+1))...)
	buffer = append(buffer, []byte("0000000000 65535 f \n")...)
	for index := 1; index <= len(objects); index++ {
		buffer = append(buffer, []byte(fmt.Sprintf("%010d 00000 n \n", offsets[index]))...)
	}
	buffer = append(buffer, []byte(fmt.Sprintf(
		"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n",
		len(objects)+1, xrefOffset))...)
	return buffer
}

func maxInt(first, second int) int {
	if first > second {
		return first
	}
	return second
}

func TestRenderPDFCoverProducesJPEG(t *testing.T) {
	requirePDFTools(t)
	dir := t.TempDir()
	path := filepath.Join(dir, "cover.pdf")
	if err := os.WriteFile(path, buildPDFWithImage(t, 900, 1350), 0o600); err != nil {
		t.Fatal(err)
	}
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	if err := os.Rename(path, filepath.Join(dir, "100%.pdf")); err != nil {
		t.Fatal(err)
	}
	if _, err := file.Seek(5, io.SeekStart); err != nil {
		t.Fatal(err)
	}
	started := time.Now()
	cover, err := renderPDFCover(context.Background(), file, PDFCoverAuto)
	if err != nil {
		t.Fatalf("renderPDFCover() error = %v", err)
	}
	if offset, err := file.Seek(0, io.SeekCurrent); err != nil || offset != 5 {
		t.Fatalf("封面渲染后原件位置 = %d, err=%v，期望 5", offset, err)
	}
	elapsed := time.Since(started)
	if len(cover) == 0 {
		t.Fatal("封面为空")
	}
	if int64(len(cover)) > pdfCoverMaxBytes {
		t.Fatalf("封面超过 10 MiB: %d", len(cover))
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(cover))
	if err != nil {
		t.Fatalf("封面无法解码: %v", err)
	}
	if format != "jpeg" {
		t.Fatalf("封面格式 = %s，期望 jpeg", format)
	}
	// -scale-to-x 800 -scale-to-y -1 保持比例，宽度不超过 800。
	if config.Width > 800 || config.Width <= 0 || config.Height <= 0 {
		t.Fatalf("封面尺寸 = %dx%d", config.Width, config.Height)
	}
	t.Logf("PDF 封面渲染：%s 耗时 %s，输出 JPEG %dx%d，%d 字节",
		filepath.Base(path), elapsed.Round(time.Millisecond), config.Width, config.Height, len(cover))
}

func TestRenderPDFCoverOffSkipsTool(t *testing.T) {
	cover, err := renderPDFCover(context.Background(), nil, PDFCoverOff)
	if err != nil {
		t.Fatalf("off 模式不应执行渲染: %v", err)
	}
	if len(cover) != 0 {
		t.Fatalf("off 模式应返回空封面，得到 %d 字节", len(cover))
	}
}

func TestRenderPDFCoverRejectsMissingFile(t *testing.T) {
	requirePDFTools(t)
	if _, err := renderPDFCover(context.Background(), nil, PDFCoverAuto); err == nil {
		t.Fatal("缺少打开的 PDF 应返回错误")
	}
}

func TestManagerGeneratesPDFCoverWhenToolAvailable(t *testing.T) {
	requirePDFTools(t)
	env := newJobsEnv(t)
	bookID, taskID := env.insertBook("pdf", "Scanned Manual", buildPDFWithImage(t, 600, 900))
	env.startManager(env.manager(1))
	task := env.waitTask(taskID, store.TaskStateSucceeded)
	if task.ErrorCode != nil {
		t.Fatalf("任务失败: %v", task.ErrorCode)
	}

	var coverID *string
	var extractionStatus string
	if err := env.db.QueryRow(`
		SELECT cover_resource_id, extraction_status FROM book_metadata WHERE book_id = ?`,
		bookID).Scan(&coverID, &extractionStatus); err != nil {
		t.Fatal(err)
	}
	if coverID == nil || *coverID != "cover:1" {
		t.Fatalf("PDF 封面引用 = %v，期望 cover:1", coverID)
	}
	if extractionStatus != "ok" {
		t.Fatalf("封面成功时 extraction_status = %q，期望 ok", extractionStatus)
	}
	for _, variant := range []string{CoverVariantGrid, CoverVariantDetail} {
		path, err := CoverFilePath(env.cache, bookID, 1, variant)
		if err != nil {
			t.Fatal(err)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("读取 %s 封面失败: %v", variant, err)
		}
		config, _, err := image.DecodeConfig(bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		wantWidth, wantHeight := CoverGridWidth, CoverGridHeight
		if variant == CoverVariantDetail {
			wantWidth, wantHeight = CoverDetailWidth, CoverDetailHeight
		}
		if config.Width != wantWidth || config.Height != wantHeight {
			t.Fatalf("%s 封面 = %dx%d，期望 %dx%d", variant, config.Width, config.Height, wantWidth, wantHeight)
		}
	}
}

func TestManagerPDFCoverFailureKeepsBookReady(t *testing.T) {
	// 用 off 模式模拟“工具不可用/渲染失败”：书籍仍 ready，封面为 null。
	env := newJobsEnv(t)
	bookID, taskID := env.insertBook("pdf", "No Cover", buildPDF(t, "No Cover", "", 2))
	manager, err := NewManager(Options{
		Store:       env.store,
		BooksDir:    env.books,
		CacheDir:    env.cache,
		Workers:     1,
		Lease:       2 * time.Second,
		Poll:        20 * time.Millisecond,
		TaskTimeout: 10 * time.Second,
		Logger:      testLogger(),
		PDFCover:    PDFCoverOff,
	})
	if err != nil {
		t.Fatal(err)
	}
	env.startManager(manager)
	env.waitTask(taskID, store.TaskStateSucceeded)
	var status, extractionStatus string
	var coverID *string
	if err := env.db.QueryRow(`SELECT status FROM books WHERE id = ?`, bookID).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if err := env.db.QueryRow(`SELECT extraction_status, cover_resource_id FROM book_metadata WHERE book_id = ?`, bookID).
		Scan(&extractionStatus, &coverID); err != nil {
		t.Fatal(err)
	}
	if status != "ready" || extractionStatus != "ok" {
		t.Fatalf("off 模式应保持 ready/ok，得到 %s/%s", status, extractionStatus)
	}
	if coverID != nil {
		t.Fatalf("off 模式封面应为 null，得到 %v", *coverID)
	}
}

// buildPDFCoverSource 生成 PNG，供不依赖 poppler 的封面生成测试使用。
func buildPDFCoverSource(t *testing.T, width, height int) []byte {
	t.Helper()
	var buffer bytes.Buffer
	if err := png.Encode(&buffer, image.NewRGBA(image.Rect(0, 0, width, height))); err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}
