//go:build linux && (amd64 || arm64)

package document

import (
	"os"
	"os/exec"
	"runtime"
	"sync"
	"unsafe"

	"golang.org/x/sys/unix"
)

// 重新执行当前二进制，避免把单向生效的限制施加给服务或其他 Go 线程。
const writerChild = "--iread-isolated-writer"
const isolationExit = 125

func init() {
	if len(os.Args) < 3 || os.Args[1] != writerChild {
		return
	}
	runtime.LockOSThread()
	if err := isolateWriter(); err != nil {
		os.Exit(isolationExit)
	}
	if os.Args[2] == "--check" {
		os.Exit(0)
	}
	if err := unix.Exec(os.Args[2], os.Args[2:], os.Environ()); err != nil {
		os.Exit(126)
	}
}

func wrapWriter(cmd *exec.Cmd) error {
	self, err := os.Executable()
	if err != nil {
		return ErrIsolation
	}
	cmd.Args = append([]string{self, writerChild}, cmd.Args...)
	cmd.Path = self
	cmd.Env = append(cmd.Env, "OSL_SOCKET_PATH=.")
	return nil
}

var checkWriterIsolation = sync.OnceValue(func() bool {
	self, err := os.Executable()
	if err != nil {
		return false
	}
	probe := exec.Command(self, writerChild, "--check")
	probe.Dir = os.TempDir()
	probe.Env = []string{}
	return probe.Run() == nil
})

const (
	read       = unix.LANDLOCK_ACCESS_FS_READ_FILE | unix.LANDLOCK_ACCESS_FS_READ_DIR
	workRights = read | unix.LANDLOCK_ACCESS_FS_MAKE_SOCK | unix.LANDLOCK_ACCESS_FS_WRITE_FILE | unix.LANDLOCK_ACCESS_FS_TRUNCATE |
		unix.LANDLOCK_ACCESS_FS_MAKE_REG | unix.LANDLOCK_ACCESS_FS_MAKE_DIR |
		unix.LANDLOCK_ACCESS_FS_REMOVE_DIR | unix.LANDLOCK_ACCESS_FS_REMOVE_FILE | unix.LANDLOCK_ACCESS_FS_REFER
)

func isolateWriter() error {
	if err := unix.Prctl(unix.PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0); err != nil {
		return err
	}
	// ABI 3 起可以限制 truncate。仅提交 v1 结构的首个 uint64，兼容较旧的内核。
	rights := uint64((unix.LANDLOCK_ACCESS_FS_TRUNCATE << 1) - 1)
	rules, _, e := unix.Syscall(unix.SYS_LANDLOCK_CREATE_RULESET, uintptr(unsafe.Pointer(&rights)), unsafe.Sizeof(rights), 0)
	if e != 0 {
		return e
	}
	defer unix.Close(int(rules))
	allow := func(path string, rights uint64) error {
		fd, err := unix.Open(path, unix.O_PATH|unix.O_CLOEXEC, 0)
		if err != nil {
			return err
		}
		defer unix.Close(fd)
		attr := unix.LandlockPathBeneathAttr{Allowed_access: rights, Parent_fd: int32(fd)}
		_, _, e := unix.Syscall6(unix.SYS_LANDLOCK_ADD_RULE, rules, unix.LANDLOCK_RULE_PATH_BENEATH, uintptr(unsafe.Pointer(&attr)), 0, 0, 0)
		if e != 0 {
			return e
		}
		return nil
	}
	if err := allow(".", workRights); err != nil {
		return err
	}
	for _, path := range []string{"/usr/bin", "/usr/lib", "/usr/lib64", "/lib", "/lib64", "/bin"} {
		if err := allow(path, read|unix.LANDLOCK_ACCESS_FS_EXECUTE); err != nil && err != unix.ENOENT {
			return err
		}
	}
	for _, path := range []string{"/usr/share", "/etc/libreoffice", "/etc/fonts", "/var/cache/fontconfig"} {
		if err := allow(path, read); err != nil && err != unix.ENOENT {
			return err
		}
	}
	for _, path := range []string{"/etc/ld.so.cache", "/etc/localtime", "/dev/urandom", "/dev/random"} {
		if err := allow(path, unix.LANDLOCK_ACCESS_FS_READ_FILE); err != nil && err != unix.ENOENT {
			return err
		}
	}
	if err := allow("/dev/null", unix.LANDLOCK_ACCESS_FS_READ_FILE|unix.LANDLOCK_ACCESS_FS_WRITE_FILE); err != nil {
		return err
	}
	if _, _, e := unix.Syscall(unix.SYS_LANDLOCK_RESTRICT_SELF, rules, 0, 0); e != 0 {
		return e
	}
	return restrictWriterNetwork()
}

func restrictWriterNetwork() error {
	arch := uint32(unix.AUDIT_ARCH_X86_64)
	if runtime.GOARCH == "arm64" {
		arch = unix.AUDIT_ARCH_AARCH64
	}
	const load = unix.BPF_LD | unix.BPF_W | unix.BPF_ABS
	const eq = unix.BPF_JMP | unix.BPF_JEQ | unix.BPF_K
	deny := unix.SockFilter{Code: unix.BPF_RET, K: unix.SECCOMP_RET_ERRNO | uint32(unix.EPERM)}
	// 先核对 seccomp_data.arch，再读取 nr。amd64 拒绝 x32 系统调用。
	filter := []unix.SockFilter{
		{Code: load, K: 4}, {Code: eq, K: arch, Jt: 1}, deny,
		{Code: load, K: 0}, {Code: unix.BPF_JMP | unix.BPF_JGE | unix.BPF_K, K: 1 << 30, Jf: 1}, deny,
	}
	for _, nr := range []uint32{unix.SYS_CONNECT, unix.SYS_IO_URING_SETUP, unix.SYS_PTRACE, unix.SYS_PROCESS_VM_READV, unix.SYS_PROCESS_VM_WRITEV, unix.SYS_PIDFD_GETFD, unix.SYS_KILL, unix.SYS_FCHMODAT, unix.SYS_FCHMODAT2, unix.SYS_FCHOWNAT, unix.SYS_SETXATTR, unix.SYS_LSETXATTR, unix.SYS_REMOVEXATTR, unix.SYS_LREMOVEXATTR} {
		filter = append(filter, unix.SockFilter{Code: eq, K: nr, Jf: 1}, deny)
	}
	// LibreOffice 优先以 access(W_OK) 探测 /tmp。将此探测限制为失败，
	// 使其选择 OSL_SOCKET_PATH 下独立的本地管道。读和存在性检查不变。
	access, mode := uint32(unix.SYS_FACCESSAT), uint32(32)
	if runtime.GOARCH == "amd64" {
		access, mode = 21, 24
		// amd64 另有不带 dirfd 的 chmod、chown 和 lchown。
		for _, nr := range []uint32{90, 92, 94} {
			filter = append(filter, unix.SockFilter{Code: eq, K: nr, Jf: 1}, deny)
		}
	}
	filter = append(filter, unix.SockFilter{Code: eq, K: access, Jf: 3}, unix.SockFilter{Code: load, K: mode}, unix.SockFilter{Code: eq, K: unix.W_OK, Jf: 1}, deny, unix.SockFilter{Code: load, K: 0})
	// Writer 使用本地 Unix 套接字。禁止创建其他地址族的套接字。
	filter = append(filter, unix.SockFilter{Code: eq, K: unix.SYS_SOCKET, Jf: 3}, unix.SockFilter{Code: load, K: 16}, unix.SockFilter{Code: eq, K: unix.AF_UNIX, Jt: 1}, deny, unix.SockFilter{Code: unix.BPF_RET, K: unix.SECCOMP_RET_ALLOW})
	prog := unix.SockFprog{Len: uint16(len(filter)), Filter: &filter[0]}
	err := unix.Prctl(unix.PR_SET_SECCOMP, unix.SECCOMP_MODE_FILTER, uintptr(unsafe.Pointer(&prog)), 0, 0)
	runtime.KeepAlive(prog)
	return err
}
