//go:build !linux

package library

import (
	"fmt"
	"io/fs"
)

func importFileIdentity(info fs.FileInfo) string {
	return fmt.Sprintf("%d-%d", info.ModTime().UnixNano(), info.Size())
}
