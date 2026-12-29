//go:build !linux || (!amd64 && !arm64)

package document

import "os/exec"

const isolationExit = 125

func wrapWriter(*exec.Cmd) error { return ErrIsolation }
func checkWriterIsolation() bool { return false }
