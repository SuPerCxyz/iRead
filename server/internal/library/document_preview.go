package library

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"

	"iread/server/internal/formats"
	"iread/server/internal/reader/document"
	"iread/server/internal/store"
)

type DocumentPreview struct {
	store.DocumentProgress
	BookID         string `json:"bookId"`
	Format         string `json:"format"`
	Kind           string `json:"kind"`
	FileVersion    string `json:"fileVersion"`
	PreviewVersion string `json:"previewVersion,omitempty"`
	IndexVersion   int64  `json:"indexVersion"`
	ByteSize       int64  `json:"byteSize,omitempty"`
	PageCount      int    `json:"pageCount,omitempty"`
}

func (s *Service) documentPreview(ctx context.Context, bookID, originalSHA string) (DocumentPreview, *os.File, *Error) {
	detail, apiErr := s.GetBookDetail(ctx, bookID)
	if apiErr != nil {
		return DocumentPreview{}, nil, apiErr
	}
	if !formats.IsDocument(detail.Format) {
		return DocumentPreview{}, nil, newError(404, "not_found", "该书籍没有文档预览")
	}
	if originalSHA != "" && originalSHA != detail.File.SHA256 {
		return DocumentPreview{}, nil, newError(409, "file_version_conflict", "原件版本已变化，请重新打开文档")
	}
	if apiErr := documentPreviewStatus(detail.Status); apiErr != nil {
		return DocumentPreview{}, nil, apiErr
	}
	preview := DocumentPreview{
		BookID:       bookID,
		Format:       detail.Format,
		FileVersion:  detail.File.SHA256,
		IndexVersion: detail.IndexVersion,
	}
	switch detail.Format {
	case formats.FormatMarkdown:
		preview.Kind = "markdown"
	case formats.FormatTXT:
		preview.Kind = "text"
	default:
		file, derived, err := document.Open(s.cacheDir, bookID, detail.File.SHA256, detail.IndexVersion)
		if err != nil {
			return DocumentPreview{}, nil, newError(409, "document_preview_missing", "文档预览需要重新生成")
		}
		preview.Kind = "pdf"
		preview.PreviewVersion = derived.SHA256
		preview.ByteSize = derived.ByteSize
		preview.PageCount = derived.Pages
		return preview, file, nil
	}
	if detail.File.ByteSize > formats.MaxDocumentTextBytes {
		return DocumentPreview{}, nil, newError(409, "document_preview_too_large", "文档超过预览大小限制，可下载原件")
	}
	return preview, nil, nil
}

func documentPreviewStatus(status string) *Error {
	switch status {
	case "ready":
		return nil
	case "error":
		return newError(409, "document_preview_failed", "文档预览生成失败，可重试或下载原件")
	case "unsupported":
		return newError(409, "document_preview_too_large", "文档超过预览大小限制，可下载原件")
	default:
		return newError(409, "not_ready", "正在准备文档预览，请稍候")
	}
}

func (s *Service) GetDocumentPreview(ctx context.Context, bookID string) (DocumentPreview, *Error) {
	preview, file, apiErr := s.documentPreview(ctx, bookID, "")
	if file != nil {
		file.Close()
	}
	if apiErr != nil {
		return preview, apiErr
	}
	progress, err := s.store.GetDocumentProgress(ctx, preview.identity())
	if err != nil {
		return DocumentPreview{}, newError(500, "internal_error", "读取文档进度失败")
	}
	preview.DocumentProgress = progress
	return preview, nil
}

func (s *Service) GetDocumentTextPart(ctx context.Context, bookID, fileVersion string, target document.TextTarget) (any, *Error) {
	preview, file, apiErr := s.documentPreview(ctx, bookID, fileVersion)
	if file != nil {
		file.Close()
	}
	if apiErr != nil {
		return nil, apiErr
	}
	if preview.Kind != "text" && preview.Kind != "markdown" {
		return nil, newError(400, "invalid_request", "该文档不支持源行读取")
	}
	part, apiErr := s.readDocumentPart(ctx, preview, target)
	if apiErr != nil {
		return nil, apiErr
	}
	identity := struct {
		BookID      string `json:"bookId"`
		FileVersion string `json:"fileVersion"`
		Kind        string `json:"kind"`
	}{bookID, fileVersion, preview.Kind}
	switch value := part.(type) {
	case document.TextWindow:
		return struct {
			Identity any `json:"identity"`
			document.TextWindow
		}{identity, value}, nil
	case document.TextExcerpt:
		return struct {
			Identity any `json:"identity"`
			document.TextExcerpt
		}{identity, value}, nil
	default:
		return nil, newError(500, "internal_error", "服务器内部错误")
	}
}

type DocumentContent struct {
	io.ReadSeeker
	MediaType string
	ETag      string
	File      *os.File
}

// OpenDocumentPreview verifies both versions before opening any response body.
func (s *Service) OpenDocumentPreview(ctx context.Context, bookID, originalSHA, previewSHA string) (DocumentContent, *Error) {
	preview, file, apiErr := s.documentPreview(ctx, bookID, originalSHA)
	if apiErr != nil {
		return DocumentContent{}, apiErr
	}
	if preview.PreviewVersion != previewSHA {
		if file != nil {
			file.Close()
		}
		return DocumentContent{}, newError(409, "document_preview_changed", "文档预览已变化，请重新打开文档")
	}
	if file != nil {
		return DocumentContent{ReadSeeker: file, File: file, MediaType: "application/pdf", ETag: preview.PreviewVersion}, nil
	}
	original, apiErr := s.OpenOriginal(ctx, bookID)
	if apiErr != nil {
		return DocumentContent{}, apiErr
	}
	defer original.File.Close()
	if original.SHA256 != originalSHA {
		return DocumentContent{}, newError(409, "file_version_conflict", "原件版本已变化，请重新打开文档")
	}
	text, err := formats.ReadDocumentText(ctx, original.File)
	if errors.Is(err, formats.ErrDocumentTextTooLarge) {
		return DocumentContent{}, newError(409, "document_preview_too_large", "文档超过预览大小限制，可下载原件")
	}
	if err != nil {
		return DocumentContent{}, newError(409, "document_preview_failed", "文档内容无法预览，可下载原件")
	}
	return DocumentContent{ReadSeeker: bytes.NewReader(text), MediaType: "text/plain; charset=utf-8", ETag: original.SHA256}, nil
}

func (s *Service) readDocumentPart(ctx context.Context, preview DocumentPreview, target document.TextTarget) (any, *Error) {
	bookID, fileVersion := preview.BookID, preview.FileVersion
	var apiErr *Error
	part, err := s.textPreviews.Read(ctx, s.cacheDir, bookID, fileVersion, preview.IndexVersion, preview.Kind == "markdown", target,
		func() (*os.File, error) {
			original, apiErr := s.OpenOriginal(ctx, bookID)
			if apiErr != nil {
				return nil, apiErr
			}
			if original.SHA256 != fileVersion {
				original.File.Close()
				return nil, newError(409, "file_version_conflict", "原件版本已变化，请重新打开文档")
			}
			return original.File, nil
		})
	if errors.As(err, &apiErr) {
		return nil, apiErr
	}
	if errors.Is(err, document.ErrTextTarget) {
		return nil, newError(400, "document_position_invalid", "位置超出当前文档范围")
	}
	if err != nil {
		return nil, newError(409, "document_preview_failed", "无法准备文档内容，请重试或下载原件")
	}
	return part, nil
}

func (p DocumentPreview) identity() store.DocumentIdentity {
	return store.DocumentIdentity{BookID: p.BookID, FileVersion: p.FileVersion, PreviewVersion: p.PreviewVersion, IndexVersion: p.IndexVersion}
}

type SaveDocumentPosition struct {
	FileVersion    string                 `json:"fileVersion"`
	PreviewVersion string                 `json:"previewVersion"`
	BaseRevision   *int64                 `json:"baseRevision"`
	Position       store.DocumentPosition `json:"position"`
}

func (s *Service) SaveDocumentPosition(ctx context.Context, bookID string, input SaveDocumentPosition) (store.DocumentProgress, *Error) {
	var empty store.DocumentProgress
	invalid := newError(400, "document_position_invalid", "文档位置无效")
	p := input.Position
	if input.FileVersion == "" || input.BaseRevision == nil || *input.BaseRevision < 0 || p.Offset == nil || *p.Offset < 0 || *p.Offset > 1 {
		return empty, invalid
	}
	preview, file, apiErr := s.documentPreview(ctx, bookID, input.FileVersion)
	if file != nil {
		file.Close()
	}
	if apiErr != nil {
		return empty, apiErr
	}
	if preview.PreviewVersion != input.PreviewVersion {
		return empty, newError(409, "file_version_conflict", "文档已更新，请重新打开")
	}
	if preview.Kind == "pdf" {
		if p.Kind != "page" || p.Page == nil || *p.Page < 1 || *p.Page > preview.PageCount || p.Line != nil || p.Chunk != nil {
			return empty, invalid
		}
	} else {
		if p.Kind != "line" || p.Page != nil || p.Line == nil || p.Chunk == nil || *p.Chunk < 0 || *p.Line < 1 {
			return empty, invalid
		}
		part, apiErr := s.readDocumentPart(ctx, preview, document.TextTarget{Mode: "position", Number: *p.Chunk})
		if apiErr != nil {
			return empty, apiErr
		}
		window, ok := part.(document.TextWindow)
		if !ok || *p.Line < window.FirstLine || *p.Line > window.LastLine {
			return empty, invalid
		}
	}
	result, err := s.store.PutDocumentProgress(ctx, preview.identity(), *input.BaseRevision, p)
	if errors.Is(err, store.ErrDocumentConflict) {
		return empty, newError(409, "revision_conflict", "阅读位置已更新，请重新读取后选择")
	}
	if err != nil {
		return empty, newError(500, "internal_error", "保存阅读位置失败")
	}
	return result, nil
}
