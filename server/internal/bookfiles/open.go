// Package bookfiles opens original files relative to the books storage root.
package bookfiles

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

var ErrInvalidPath = errors.New("bookfiles: invalid storage path")

// LocalPath validates a registered storage path. Percent signs are literal
// filename characters, and URL escaping is handled at the HTTP boundary.
func LocalPath(rel string) (string, error) {
	if rel == "." || !fs.ValidPath(rel) || strings.ContainsAny(rel, "\\\x00") {
		return "", ErrInvalidPath
	}
	local, err := filepath.Localize(rel)
	if err != nil {
		return "", ErrInvalidPath
	}
	return local, nil
}

// Open returns a read-only regular file that remains usable after the root closes.
func Open(booksDir, rel string) (*os.File, os.FileInfo, error) {
	local, err := LocalPath(rel)
	if err != nil {
		return nil, nil, err
	}
	root, err := os.OpenRoot(booksDir)
	if err != nil {
		return nil, nil, err
	}
	defer root.Close()

	file, err := openReadOnly(root, local)
	if err != nil {
		return nil, nil, err
	}
	info, err := file.Stat()
	if err != nil {
		_ = file.Close()
		return nil, nil, err
	}
	if !info.Mode().IsRegular() {
		_ = file.Close()
		return nil, nil, errors.New("bookfiles: original is not a regular file")
	}
	return file, info, nil
}
