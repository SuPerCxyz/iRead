package formats

import (
	"archive/zip"
	"context"
	"image"
	_ "image/gif"  // 注册 GIF 解码器
	_ "image/jpeg" // 注册 JPEG 解码器
	_ "image/png"  // 注册 PNG 解码器
	"io"
	"os"
	"path"
	"sort"
	"strings"
)

func validateCBZ(ctx context.Context, f *os.File, size int64) (Result, error) {
	pages, err := CBZPages(ctx, f, size)
	if err != nil {
		return Result{}, err
	}
	for _, page := range pages {
		if err := validateComicImage(ctx, page.File); err != nil {
			return Result{}, err
		}
	}

	return Result{
		Format:    FormatCBZ,
		MediaType: MediaTypeCBZ,
		PageCount: len(pages),
		Authors:   []string{},
		HasCover:  true,
		Readable:  true,
	}, nil
}

// CBZPage is a regular ZIP image and its canonical path within the archive.
type CBZPage struct {
	Path    string
	File    *zip.File
	Ordinal int
}

// CBZPages returns the bounded, unambiguous image directory in reading order.
// The returned ZIP entries use the original file descriptor, which the caller owns.
func CBZPages(ctx context.Context, f *os.File, size int64) ([]CBZPage, error) {
	pages, err := scanCBZ(ctx, f, size)
	if err != nil {
		return nil, err
	}
	sort.Slice(pages, func(i, j int) bool {
		return NaturalLess(pages[i].Path, pages[j].Path)
	})
	return pages, nil
}

// CBZPageAt reads a previously validated directory position and rechecks the
// selected entry. The page index is keyed by the immutable original version.
func CBZPageAt(ctx context.Context, f *os.File, size int64, ordinal int, pagePath string) (*zip.File, error) {
	if size > MaxFileSize {
		return nil, ErrFileTooLarge
	}
	directory, err := readZIPDirectory(ctx, f, size)
	if err != nil {
		return nil, err
	}
	if ordinal < 0 || ordinal >= len(directory.File) {
		return nil, os.ErrNotExist
	}
	entry := directory.File[ordinal]
	normalized, err := NormalizeComicPath(entry.Name)
	if err != nil {
		return nil, err
	}
	if _, err := checkZIPEntry(entry, 0); err != nil {
		return nil, err
	}
	if normalized != pagePath || entry.FileInfo().IsDir() || !IsComicImagePath(normalized) {
		return nil, os.ErrNotExist
	}
	return entry, nil
}

func scanCBZ(ctx context.Context, f *os.File, size int64) ([]CBZPage, error) {
	if size > MaxFileSize {
		return nil, ErrFileTooLarge
	}
	archive, err := inspectZIP(ctx, f, size)
	if err != nil {
		return nil, err
	}
	pages := make([]CBZPage, 0, len(archive.list))
	seenPaths := make(map[string]struct{}, len(archive.list))
	for ordinal, entry := range archive.list {
		if ctx.Err() != nil {
			return nil, timeoutErr(ctx)
		}
		normalized := cleanComicPath(entry.Name)
		if normalized == "." {
			return nil, &ValidationError{Reason: ReasonArchivePathTraversal}
		}
		if entry.FileInfo().IsDir() {
			continue
		}
		if _, seen := seenPaths[normalized]; seen {
			return nil, &ValidationError{Reason: ReasonCorruptContainer}
		}
		seenPaths[normalized] = struct{}{}
		if IsComicImagePath(normalized) {
			pages = append(pages, CBZPage{Path: normalized, File: entry, Ordinal: ordinal})
		}
	}
	if len(pages) == 0 {
		return nil, &ValidationError{Reason: ReasonCorruptContainer}
	}
	return pages, nil
}

// IsComicImagePath applies the page extension and packaging metadata rules to a
// canonical archive path.
func IsComicImagePath(archivePath string) bool {
	base := path.Base(archivePath)
	if strings.HasPrefix(base, "._") {
		return false
	}
	for _, segment := range strings.Split(archivePath, "/") {
		if segment == "__MACOSX" {
			return false
		}
	}
	switch strings.ToLower(path.Ext(base)) {
	case ".jpg", ".jpeg", ".png", ".gif":
		return true
	default:
		return false
	}
}

// NormalizeComicPath validates the relative archive path and converts its separators.
func NormalizeComicPath(name string) (string, error) {
	if reason := validateArchivePath(name); reason != "" {
		return "", &ValidationError{Reason: reason}
	}
	normalized := cleanComicPath(name)
	if normalized == "." {
		return "", &ValidationError{Reason: ReasonArchivePathTraversal}
	}
	return normalized, nil
}

func cleanComicPath(name string) string {
	return path.Clean(strings.ReplaceAll(name, `\`, "/"))
}

// validateComicImage 只读取图片头部判断尺寸；不会解码整张图片。
func validateComicImage(ctx context.Context, zf *zip.File) error {
	rc, err := zf.Open()
	if err != nil {
		return &ValidationError{Reason: ReasonCorruptContainer}
	}
	defer rc.Close()

	limited := &io.LimitedReader{R: ctxReader{ctx: ctx, r: rc}, N: maxImageHeaderBytes}
	config, _, err := image.DecodeConfig(limited)
	if err != nil {
		if ctx.Err() != nil {
			return timeoutErr(ctx)
		}
		return &ValidationError{Reason: ReasonCorruptContainer}
	}
	if config.Width <= 0 || config.Height <= 0 || config.Width > MaxImageSide || config.Height > MaxImageSide {
		return &ValidationError{Reason: ReasonImagePixelLimit}
	}
	pixels := int64(config.Width) * int64(config.Height)
	if pixels > MaxImagePixels {
		return &ValidationError{Reason: ReasonImagePixelLimit}
	}
	return nil
}
