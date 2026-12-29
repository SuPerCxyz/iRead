package httpapi

import "golang.org/x/sys/unix"

func cacheDisk(dir string) *diskCapacity {
	var stats unix.Statfs_t
	if err := unix.Statfs(dir, &stats); err != nil || stats.Bsize <= 0 {
		return nil
	}
	return &diskCapacity{TotalBytes: stats.Blocks * uint64(stats.Bsize), AvailableBytes: stats.Bavail * uint64(stats.Bsize)}
}
