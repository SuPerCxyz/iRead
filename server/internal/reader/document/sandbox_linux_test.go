//go:build linux && (amd64 || arm64)

package document

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"

	"golang.org/x/sys/unix"
)

func TestWriterIsolation(t *testing.T) {
	if os.Getenv("IREAD_TEST_WRITER_CHILD") == "yes" {
		runtime.LockOSThread()
		if err := isolateWriter(); err != nil {
			os.Exit(125)
		}
		if err := os.WriteFile("probe", []byte("ok"), 0600); err != nil {
			os.Exit(1)
		}
		if _, err := os.ReadFile("../control"); !os.IsPermission(err) {
			os.Exit(2)
		}
		if err := os.WriteFile("../control", nil, 0600); !os.IsPermission(err) {
			os.Exit(3)
		}
		for _, domain := range []int{unix.AF_INET, unix.AF_INET6} {
			if _, err := unix.Socket(domain, unix.SOCK_STREAM, 0); err != unix.EPERM {
				os.Exit(4)
			}
		}
		os.Exit(0)
	}
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "control"), []byte("isolated"), 0600); err != nil {
		t.Fatal(err)
	}
	work := filepath.Join(root, "convert")
	if err := os.Mkdir(work, 0700); err != nil {
		t.Fatal(err)
	}
	child := exec.Command(os.Args[0], "-test.run=^TestWriterIsolation$")
	child.Dir = work
	child.Env = []string{"IREAD_TEST_WRITER_CHILD=yes"}
	if err := child.Run(); err != nil {
		t.Fatal(err)
	}
	if body, err := os.ReadFile(filepath.Join(root, "control")); err != nil || string(body) != "isolated" {
		t.Fatal("outside work modified")
	}
}
