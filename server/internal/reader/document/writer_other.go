//go:build !unix

package document

import "os/exec"

func configureWriterCancellation(_ *exec.Cmd) {}
