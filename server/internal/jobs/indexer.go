package jobs

import (
	"context"
	"errors"
	"math"
	"os"
	"strings"

	"iread/server/internal/bookfiles"
	"iread/server/internal/formats"
	"iread/server/internal/nativebook"
	"iread/server/internal/reader/document"
	"iread/server/internal/store"
	"iread/server/internal/titles"
)

type phaseReporter func(phase string, completed int64) error

// extraction 是格式解析的中间结果。封面仍是原始图片字节，由 manager 统一
// 生成受限派生尺寸；解析器不直接写 cache 或数据库。
type extraction struct {
	Title         *string
	Subtitle      *string
	Description   *string
	Language      *string
	Publisher     *string
	PublishedAt   *string
	Identifier    *string
	Authors       []string
	Series        *string
	SeriesIndex   *float64
	PageCount     *int64
	TOC           []store.BookTOCEntry
	Cover         []byte
	CoverExpected bool
	Partial       bool
}

func (m *Manager) indexBook(ctx context.Context, task store.Task) (store.BookIndexData, error) {
	if task.Kind != store.TaskKindBookIndex {
		return store.BookIndexData{}, newIndexError(
			ErrorCodeUnsupportedTask, "暂不支持该后台任务", false, nil)
	}
	if task.BookID == nil {
		return store.BookIndexData{}, newIndexError(
			ErrorCodeBookUnavailable, "索引任务缺少书籍", false, nil)
	}
	source, err := m.store.GetBookSource(ctx, *task.BookID)
	if err != nil {
		if errors.Is(err, store.ErrBookNotFound) {
			return store.BookIndexData{}, newIndexError(
				ErrorCodeBookUnavailable, "书籍或原件不存在", false, err)
		}
		return store.BookIndexData{}, err
	}
	if source.IndexVersion == math.MaxInt64 {
		return store.BookIndexData{}, newIndexError(
			ErrorCodeInternal, "书籍索引版本已达上限", false, nil)
	}
	report := func(phase string, completed int64) error {
		return m.reportPhase(ctx, task.ID, phase, completed)
	}
	if err := report("metadata", 0); err != nil {
		return store.BookIndexData{}, err
	}

	format := strings.ToLower(strings.TrimSpace(source.Format))
	if format == "" {
		format = strings.ToLower(strings.TrimSpace(source.Extension))
	}

	result, err := m.extractOriginal(ctx, source, format, report)
	if err != nil {
		return store.BookIndexData{}, err
	}

	partial := result.Partial
	if result.Series == nil {
		// EPUB 由 OPF 提供系列；漫画按原始文件名解析，PDF 本期不提取。
		result.Series, result.SeriesIndex = seriesFromFileName(format, source.OriginalName)
	}
	coverGenerated := false
	if len(result.Cover) > 0 {
		grid, detail, coverErr := generateCoverJPEGsSafely(result.Cover)
		if coverErr != nil {
			m.logger.Warn("封面生成失败，按部分成功处理",
				"bookId", source.BookID, "taskId", task.ID, "error", coverErr)
			partial = true
		} else if writeErr := writeCoverFiles(m.cacheDir, source.BookID, source.IndexVersion+1, grid, detail); writeErr != nil {
			m.logger.Warn("封面写入失败，按部分成功处理",
				"bookId", source.BookID, "taskId", task.ID, "error", writeErr)
			partial = true
		} else {
			coverGenerated = true
		}
	} else if result.CoverExpected {
		partial = true
	}

	if err := report("finalize", 3); err != nil {
		return store.BookIndexData{}, err
	}

	title := result.Title
	if title == nil || strings.TrimSpace(*title) == "" {
		fallback := strings.TrimSpace(source.DisplayTitle)
		if fallback != "" {
			title = &fallback
		}
	}
	// 上传阶段可能还不知道作者（PDF Info 由索引阶段才解析），因此文件名中的
	// “(作者)”只能在索引阶段剥离。只在用户未手动改名时更新显示书名。
	if cleaned := titles.Clean(source.DisplayTitle, result.Authors); cleaned != "" && cleaned != source.DisplayTitle {
		if updateErr := m.store.UpdateDisplayTitleIfNotUserSet(ctx, source.BookID, cleaned); updateErr != nil {
			m.logger.Warn("更新清洗后的显示书名失败，保留原值",
				"bookId", source.BookID, "taskId", task.ID, "error", updateErr)
		}
	}
	status := "ok"
	if partial {
		status = "partial"
	}
	return store.BookIndexData{
		Format:           format,
		Title:            title,
		Subtitle:         result.Subtitle,
		Description:      result.Description,
		Language:         result.Language,
		Publisher:        result.Publisher,
		PublishedAt:      result.PublishedAt,
		Identifier:       result.Identifier,
		Authors:          result.Authors,
		Series:           result.Series,
		SeriesIndex:      result.SeriesIndex,
		PageCount:        result.PageCount,
		TOC:              result.TOC,
		CoverGenerated:   coverGenerated,
		ExtractionStatus: status,
	}, nil
}

func (m *Manager) extractOriginal(ctx context.Context, source store.BookSource, format string, report phaseReporter) (extraction, error) {
	if format == formats.FormatCBR {
		// The RAR reader owns the rooted descriptors for its streaming sessions.
		if _, err := bookfiles.LocalPath(source.StorageRelPath); err != nil {
			return extraction{}, newIndexError(ErrorCodeBookUnavailable, "原件路径不可用", false, err)
		}
		return m.extractCBR(ctx, source, report)
	}
	file, info, err := bookfiles.Open(m.booksDir, source.StorageRelPath)
	switch {
	case errors.Is(err, bookfiles.ErrInvalidPath):
		return extraction{}, newIndexError(ErrorCodeBookUnavailable, "原件路径不可用", false, err)
	case err != nil:
		return extraction{}, fileUnavailable(err)
	}
	defer file.Close()
	switch format {
	case formats.FormatMOBI, formats.FormatAZW3, formats.FormatFB2, formats.FormatFB2ZIP:
		book, err := nativebook.Read(ctx, file, info.Size(), format)
		if err != nil {
			return extraction{}, newIndexError(ErrorCodeUnsupported, "无法解析电子书原件", false, err)
		}
		return extraction{Title: &book.Title, Authors: book.Authors, Cover: book.Cover}, nil
	case formats.FormatEPUB:
		return extractEPUB(ctx, file, info.Size(), source.DisplayTitle, report)
	case formats.FormatPDF:
		return extractPDF(ctx, file, source.DisplayTitle, report, m.pdfCoverMode, m.logger)
	case formats.FormatCBZ:
		return extractCBZ(ctx, file, info.Size(), source.DisplayTitle, report)
	case formats.FormatMarkdown, formats.FormatTXT:
		return extraction{}, nil
	case formats.FormatDOCX, formats.FormatDOC, formats.FormatRTF, formats.FormatODT:
		return m.extractOfficeDocument(ctx, source, file)
	default:
		return extraction{}, newIndexError(ErrorCodeUnsupported, "不支持的图书格式", false, nil)
	}
}

func (m *Manager) extractOfficeDocument(ctx context.Context, source store.BookSource, file *os.File) (extraction, error) {
	preview, err := document.Convert(ctx, m.cacheDir, source.BookID, source.SHA256, source.IndexVersion+1, file, source.Format)
	switch {
	case err == nil:
		pageCount := int64(preview.Pages)
		return extraction{PageCount: &pageCount}, nil
	case ctx.Err() != nil:
		return extraction{}, ctx.Err()
	case errors.Is(err, document.ErrConversionSize):
		return extraction{}, newIndexError("document_preview_too_large", "文档超过预览大小限制，可下载原件", false, nil)
	case errors.Is(err, document.ErrIsolation):
		return extraction{}, newIndexError("document_isolation_unavailable", "文档隔离不可用，请检查 Linux Landlock 与 seccomp 后重试，或下载原件", true, nil)
	case errors.Is(err, document.ErrWriterUnavailable):
		return extraction{}, newIndexError("document_writer_unavailable", "服务器暂无法转换文档，可稍后重试", true, nil)
	case errors.Is(err, context.DeadlineExceeded):
		return extraction{}, newIndexError("document_conversion_timeout", "文档预览转换超时，可重试或下载原件", true, nil)
	default:
		return extraction{}, newIndexError("document_conversion_failed", "文档预览转换失败，可重试或下载原件", true, nil)
	}
}

func fileUnavailable(cause error) error {
	return newIndexError(ErrorCodeFileUnavailable, "原件暂时不可用", true, cause)
}

func invalidBookFile(cause error) error {
	return newIndexError(ErrorCodeInvalidFile, "图书容器损坏或无法解析", false, cause)
}
