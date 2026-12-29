package library

import (
	"bytes"
	"context"
	"image/jpeg"
	"io"
	"os"
	"path/filepath"
	"strconv"
)

// 启动时读取仍可用的旧版外部封面，之后清理派生缓存不会影响用户选择。
func (s *Service) preserveLegacyCovers(ctx context.Context) error {
	if s.coverRoot == "" {
		return nil
	}
	items, err := s.store.LegacyCovers(ctx)
	if err != nil {
		return err
	}
	for _, item := range items {
		base := filepath.Join(item.BookID, strconv.FormatInt(item.Version, 10))
		grid := s.readLegacyJPEG(filepath.Join(base, "grid.jpg"))
		detail := s.readLegacyJPEG(filepath.Join(base, "detail.jpg"))
		if grid == nil && detail == nil {
			s.logger.Warn("升级前的外部封面缺失，请重新选择", "bookId", item.BookID)
			continue
		}
		if grid == nil {
			grid = detail
		}
		if detail == nil {
			detail = grid
		}
		if err := s.store.PreserveLegacyCover(ctx, item, grid, detail); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) readLegacyJPEG(name string) []byte {
	f, err := os.OpenInRoot(s.coverRoot, name)
	if err != nil {
		return nil
	}
	defer f.Close()
	info, err := f.Stat()
	const limit = 8 << 20
	if err != nil || !info.Mode().IsRegular() || info.Size() > limit {
		return nil
	}
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || len(data) > limit {
		return nil
	}
	if _, err := jpeg.DecodeConfig(bytes.NewReader(data)); err != nil {
		return nil
	}
	return data
}
