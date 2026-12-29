package library

import (
	"fmt"
	"io/fs"
	"syscall"
)

func importFileIdentity(info fs.FileInfo) string {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return ""
	}
	return fmt.Sprintf("%d-%d-%d-%d-%d-%d", stat.Dev, stat.Ino, stat.Ctim.Sec, stat.Ctim.Nsec, info.ModTime().UnixNano(), info.Size())
}
