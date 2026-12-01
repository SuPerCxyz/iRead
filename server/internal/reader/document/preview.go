package document

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// CacheKind is the derived cache directory for Writer previews.
const CacheKind = "documents"

const maxPreviewBytes = 128 << 20

var ErrPreviewMissing = errors.New("document preview is missing")

type Preview struct {
	SHA256   string `json:"sha256"`
	ByteSize int64  `json:"byteSize"`
	Pages    int    `json:"pages"`
}

func previewDir(bookID, originalSHA string, indexVersion int64) (string, bool) {
	if !isHex(bookID, 32) || !isHex(originalSHA, 64) || indexVersion <= 0 {
		return "", false
	}
	return filepath.Join(CacheKind, bookID, originalSHA, strconv.FormatInt(indexVersion, 10)), true
}

func isHex(value string, length int) bool {
	return len(value) == length && strings.Trim(value, "0123456789abcdefABCDEF") == ""
}

// Open returns the complete PDF for the requested original and committed index version.
func Open(cacheDir, bookID, originalSHA string, indexVersion int64) (*os.File, Preview, error) {
	dir, ok := previewDir(bookID, originalSHA, indexVersion)
	if !ok || cacheDir == "" {
		return nil, Preview{}, ErrPreviewMissing
	}
	root, err := os.OpenRoot(cacheDir)
	if err != nil {
		return nil, Preview{}, ErrPreviewMissing
	}
	defer root.Close()
	manifest, err := root.Open(filepath.Join(dir, "preview.json"))
	if err != nil {
		return nil, Preview{}, ErrPreviewMissing
	}
	defer manifest.Close()
	var preview Preview
	info, err := manifest.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > 1024 ||
		json.NewDecoder(io.LimitReader(manifest, 1024)).Decode(&preview) != nil ||
		!isHex(preview.SHA256, 64) || preview.ByteSize <= 0 || preview.ByteSize > maxPreviewBytes || preview.Pages <= 0 {
		return nil, Preview{}, ErrPreviewMissing
	}
	file, err := root.Open(filepath.Join(dir, "preview.pdf"))
	if err != nil {
		return nil, Preview{}, ErrPreviewMissing
	}
	info, err = file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() != preview.ByteSize {
		file.Close()
		return nil, Preview{}, ErrPreviewMissing
	}
	return file, preview, nil
}
