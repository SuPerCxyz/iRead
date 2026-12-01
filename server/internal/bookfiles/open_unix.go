//go:build unix

package bookfiles

import (
	"os"
	"syscall"
)

func openReadOnly(root *os.Root, path string) (*os.File, error) {
	// Opening a named pipe must return so Open can reject it as non-regular.
	return root.OpenFile(path, os.O_RDONLY|syscall.O_NONBLOCK, 0)
}
