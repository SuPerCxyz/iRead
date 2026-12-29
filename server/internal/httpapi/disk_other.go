//go:build !linux

package httpapi

func cacheDisk(string) *diskCapacity { return nil }
