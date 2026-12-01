package jobs

import (
	"context"
	"os"
	"strings"

	"iread/server/internal/formats"
	"iread/server/internal/store"
)

func extractCBZ(ctx context.Context, file *os.File, size int64, displayTitle string, report phaseReporter) (extraction, error) {
	pages, err := formats.CBZPages(ctx, file, size)
	if err != nil {
		if contextDone(ctx, err) {
			return extraction{}, err
		}
		return extraction{}, invalidBookFile(err)
	}

	result := extraction{
		Authors:       []string{},
		TOC:           []store.BookTOCEntry{},
		CoverExpected: true,
	}
	title := strings.TrimSpace(displayTitle)
	if title != "" {
		result.Title = &title
	}
	pageCount := int64(len(pages))
	result.PageCount = &pageCount

	if err := report("toc", 1); err != nil {
		return extraction{}, err
	}
	if err := report("cover", 2); err != nil {
		return extraction{}, err
	}
	cover, err := readZipFile(ctx, pages[0].File, maxCoverBytes)
	if err != nil {
		if contextDone(ctx, err) {
			return extraction{}, err
		}
		// 首图损坏时仍保留页数与原件，跳过封面并标记 partial。
		result.Partial = true
	} else {
		result.Cover = cover
	}
	return result, nil
}
