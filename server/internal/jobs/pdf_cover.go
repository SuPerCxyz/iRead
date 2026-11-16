package jobs

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const (
	// pdfCoverTimeout 是单次 pdftoppm 渲染预算；超时只跳过封面。
	pdfCoverTimeout = 5 * time.Second
	// pdfCoverMaxBytes 是可接受的渲染输出上限，防止异常输出占满内存。
	pdfCoverMaxBytes int64 = 10 << 20
	// pdfCoverResolution 与目标宽度：先按 80 DPI 缩小，再限制到 800px。
	pdfCoverResolution = "80"
	pdfCoverMaxWidth   = "800"
)

// PDFCoverMode 控制 PDF 首屏封面策略。
type PDFCoverMode string

const (
	// PDFCoverAuto 在 pdftoppm 可用时渲染首屏，缺失时静默降级。
	PDFCoverAuto PDFCoverMode = "auto"
	// PDFCoverOff 完全跳过 PDF 封面渲染。
	PDFCoverOff PDFCoverMode = "off"
)

// PDFCoverModeFrom 解析 IREAD_PDF_COVER；未知值按 auto 处理。
func PDFCoverModeFrom(value string) PDFCoverMode {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "off":
		return PDFCoverOff
	default:
		return PDFCoverAuto
	}
}

// renderPDFCover 用 pdftoppm 渲染第一页为 JPEG 并返回原始字节。
//
// 安全边界：只从服务端登记的原件路径读取，不使用任何客户端参数；临时文件
// 写入容器 tmp 且文件名由 os.CreateTemp 随机生成；输出受 10 MiB 上限约束；
// 子进程不继承 stdin、不产生 shell，也不以 root 身份额外提升权限。
func renderPDFCover(ctx context.Context, filePath string, mode PDFCoverMode) ([]byte, error) {
	if mode == PDFCoverOff {
		return nil, nil
	}
	toolPath, err := exec.LookPath("pdftoppm")
	if err != nil {
		return nil, fmt.Errorf("pdftoppm 不可用: %w", err)
	}

	renderCtx, cancel := context.WithTimeout(ctx, pdfCoverTimeout)
	defer cancel()

	// 临时目录由容器 TMPDIR 决定；Prefix 随机后缀由 CreateTemp 生成。
	tempDir, err := os.MkdirTemp("", "iread-pdf-cover-*")
	if err != nil {
		return nil, fmt.Errorf("创建封面临时目录失败: %w", err)
	}
	defer os.RemoveAll(tempDir)

	outputPrefix := filepath.Join(tempDir, "page")
	command := exec.CommandContext(renderCtx, toolPath,
		"-f", "1", "-l", "1",
		"-jpeg",
		"-r", pdfCoverResolution,
		"-scale-to-x", pdfCoverMaxWidth,
		"-scale-to-y", "-1",
		"-singlefile",
		filePath,
		outputPrefix,
	)
	// 只暴露固定环境；不继承调用方可能包含密钥的完整环境。
	command.Env = []string{
		"PATH=" + filepath.Dir(toolPath),
		"HOME=/nonexistent",
		"TMPDIR=" + tempDir,
	}
	command.Stdin = nil
	if err := command.Run(); err != nil {
		if renderCtx.Err() != nil {
			return nil, fmt.Errorf("PDF 封面渲染超时: %w", renderCtx.Err())
		}
		return nil, fmt.Errorf("PDF 封面渲染失败: %w", err)
	}

	outputPath := outputPrefix + ".jpg"
	info, err := os.Lstat(outputPath)
	if err != nil {
		return nil, fmt.Errorf("读取封面输出失败: %w", err)
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("封面输出不是普通文件")
	}
	if info.Size() <= 0 || info.Size() > pdfCoverMaxBytes {
		return nil, fmt.Errorf("封面输出大小异常: %d", info.Size())
	}
	data, err := os.ReadFile(outputPath)
	if err != nil {
		return nil, fmt.Errorf("读取封面输出失败: %w", err)
	}
	if int64(len(data)) > pdfCoverMaxBytes {
		return nil, errors.New("封面输出超过 10 MiB")
	}
	return data, nil
}
