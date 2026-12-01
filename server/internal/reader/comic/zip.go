package comic

import (
	"context"
	"errors"
	"io"
	"os"

	"iread/server/internal/formats"
)

func (b *Builder) cbzPages(ctx context.Context, source Source) (*os.File, []formats.CBZPage, error) {
	file, size, err := openStorageFile(b.booksDir, source.StorageRelPath)
	if err != nil {
		return nil, nil, err
	}
	pages, err := formats.CBZPages(ctx, file, size)
	if err != nil {
		_ = file.Close()
		return nil, nil, cbzReadError(ctx, err)
	}
	return file, pages, nil
}

func (b *Builder) buildZIP(ctx context.Context, source Source) ([]indexedPage, error) {
	file, entries, err := b.cbzPages(ctx, source)
	if err != nil {
		return nil, err
	}
	defer file.Close()

	pages := make([]indexedPage, 0, len(entries))
	for _, entry := range entries {
		reader, err := entry.File.Open()
		if err != nil {
			return nil, ErrInvalidArchive
		}
		width, height, mediaType, err := inspectImageConfig(ctx, reader)
		_ = reader.Close()
		if err != nil {
			return nil, err
		}
		pages = append(pages, indexedPage{
			path: entry.Path, ordinal: entry.Ordinal, width: width, height: height,
			mediaType: mediaType, size: int64(entry.File.UncompressedSize64),
		})
	}
	return pages, nil
}

func (b *Builder) zipEntryIndex(ctx context.Context, source Source) (*entryIndex, error) {
	file, entries, err := b.cbzPages(ctx, source)
	if err != nil {
		return nil, err
	}
	defer file.Close()

	index := &entryIndex{byResource: make(map[string]entryRef, len(entries))}
	for _, entry := range entries {
		resourceID := ResourceID(entry.Path)
		if _, exists := index.byResource[resourceID]; exists {
			return nil, ErrInvalidArchive
		}
		index.byResource[resourceID] = entryRef{path: entry.Path, ordinal: entry.Ordinal}
	}
	return index, nil
}

func (b *Builder) readZIPPage(ctx context.Context, source Source, reference entryRef, fn func(io.Reader, int64) error) error {
	file, size, err := openStorageFile(b.booksDir, source.StorageRelPath)
	if err != nil {
		return err
	}
	defer file.Close()

	target, err := formats.CBZPageAt(ctx, file, size, reference.ordinal, reference.path)
	if err != nil {
		return cbzReadError(ctx, err)
	}
	if target.UncompressedSize64 == 0 {
		return ErrArchiveLimit
	}
	reader, err := target.Open()
	if err != nil {
		return ErrInvalidArchive
	}
	defer reader.Close()

	pageSize := int64(target.UncompressedSize64)
	limited := &io.LimitedReader{R: contextReader{ctx: ctx, reader: reader}, N: pageSize + 1}
	if err := fn(limited, pageSize); err != nil {
		return normalizeContextError(ctx, err)
	}
	if limited.N <= 0 {
		return ErrInvalidArchive
	}
	return nil
}

func cbzReadError(ctx context.Context, err error) error {
	if ctx.Err() != nil {
		return normalizeContextError(ctx, err)
	}
	switch {
	case errors.Is(err, os.ErrNotExist):
		return ErrPageNotFound
	case errors.Is(err, formats.ErrFileTooLarge):
		return ErrArchiveLimit
	}
	var rejected *formats.ValidationError
	if errors.As(err, &rejected) {
		switch rejected.Reason {
		case formats.ReasonArchivePathTraversal, formats.ReasonArchiveSymlink:
			return ErrUnsafeArchive
		case formats.ReasonEncryptedArchive:
			return ErrEncryptedArchive
		case formats.ReasonArchiveEntryLimit, formats.ReasonArchiveUncompressed, formats.ReasonArchiveCompressionRatio:
			return ErrArchiveLimit
		}
	}
	return ErrInvalidArchive
}

type contextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r contextReader) Read(buffer []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.reader.Read(buffer)
}
