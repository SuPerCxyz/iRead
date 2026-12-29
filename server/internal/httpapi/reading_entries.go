package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"iread/server/internal/reader/epub"
	"iread/server/internal/store"
)

const (
	epubChapterSource = "epub-toc"
	pdfChapterSource  = "pdf-outline"
)

type epubChapterLocator struct {
	LocatorVersion  int     `json:"locatorVersion"`
	SpineIndex      int     `json:"spineIndex"`
	ResourceID      string  `json:"resourceId"`
	Href            string  `json:"href"`
	AnchorID        *string `json:"anchorId"`
	ChapterProgress int     `json:"chapterProgress"`
}

type pdfChapterLocator struct {
	Page int      `json:"page"`
	Left *float64 `json:"left,omitempty"`
	Top  *float64 `json:"top,omitempty"`
}

type chapterFavoriteInput struct {
	Expected *struct {
		ID    *int64  `json:"id"`
		Saved *bool   `json:"saved"`
		Note  *string `json:"note"`
	} `json:"expected"`
	Desired *struct {
		Saved *bool   `json:"saved"`
		Note  *string `json:"note"`
	} `json:"desired"`
	FileVersion string             `json:"fileVersion"`
	Source      string             `json:"source"`
	Path        []*int             `json:"path"`
	Saved       *bool              `json:"saved"`
	Titles      []string           `json:"titles"`
	Locator     *pdfChapterLocator `json:"locator"`
}

type chapterFavoriteChange struct {
	Saved *bool   `json:"saved"`
	Note  *string `json:"note"`
}

func readingNote(value string) (string, bool) {
	if len(value) > 8*1024 || strings.ContainsFunc(value, func(r rune) bool {
		return unicode.IsControl(r) && r != '\n' && r != '\r' && r != '\t'
	}) {
		return "", false
	}
	if strings.TrimSpace(value) == "" {
		return "", true
	}
	return value, true
}

func validSectionTitles(titles []string, maxCount int) bool {
	if len(titles) > maxCount {
		return false
	}
	for _, title := range titles {
		if len(title) > 32*1024 || strings.TrimSpace(title) == "" || strings.ContainsRune(title, 0) {
			return false
		}
	}
	return true
}

func spatialChapterPoint(value *float64) bool {
	return value == nil || *value >= -1_000_000 && *value <= 1_000_000
}

func validatedChapterPath(input []*int, maxDepth, maxIndex int) ([]int, bool) {
	if len(input) == 0 || len(input) > maxDepth {
		return nil, false
	}
	path := make([]int, 0, len(input))
	for _, offset := range input {
		if offset == nil || *offset < 0 || *offset >= maxIndex {
			return nil, false
		}
		path = append(path, *offset)
	}
	return path, true
}

func errOrInvalidReader(err error) error {
	if err == nil {
		return store.ErrReaderInvalidInput
	}
	return err
}

// EPUB 的目录目标、所在 spine 和章节路径取自当前原件的现有清单。
func (h *ReaderDataHandlers) epubChapterTarget(ctx context.Context, book ReaderBookRef, input []*int) (store.ChapterFavorite, epubChapterLocator, error) {
	var item store.ChapterFavorite
	var locator epubChapterLocator
	path, ok := validatedChapterPath(input, 5000, 5000)
	if !ok {
		return item, locator, store.ErrReaderInvalidInput
	}
	stored, found, err := h.store.GetBookManifest(ctx, book.BookID)
	if err != nil {
		return item, locator, err
	}
	var manifest epub.Manifest
	if !found || stored.FileVersion != book.FileVersion || stored.Format != epub.FormatEPUB ||
		json.Unmarshal(stored.ManifestJSON, &manifest) != nil || manifest.FileVersion != book.FileVersion ||
		manifest.BookID != book.BookID || !manifest.ReadingCapabilities.CanRead {
		return item, locator, store.ErrReaderInvalidInput
	}
	var entry epub.TOCItem
	children := manifest.TOC
	for _, offset := range path {
		if offset >= len(children) {
			return item, locator, store.ErrReaderInvalidInput
		}
		entry = children[offset]
		if entry.Title != "" {
			item.Titles = append(item.Titles, entry.Title)
		}
		children = entry.Children
	}
	if entry.ResourceID == "" || entry.Href == "" {
		return item, locator, store.ErrReaderInvalidInput
	}
	for _, section := range manifest.FormatData.Spine {
		if section.ResourceID != entry.ResourceID || section.Href != entry.Href {
			continue
		}
		item.BookID, item.FileVersion, item.Source, item.Path = book.BookID, book.FileVersion, epubChapterSource, path
		locator = epubChapterLocator{LocatorVersion: 1, SpineIndex: section.Index, ResourceID: section.ResourceID, Href: section.Href}
		if entry.Fragment != "" {
			locator.AnchorID = &entry.Fragment
		}
		item.Locator, _ = json.Marshal(locator)
		return item, locator, nil
	}
	return item, locator, store.ErrReaderInvalidInput
}

func (h *ReaderDataHandlers) handleChapterFavorites(w http.ResponseWriter, r *http.Request) {
	bookID := r.PathValue("bookId")
	if !validReaderID(bookID) {
		h.writeReaderToolStoreError(w, r, store.ErrBookNotFound)
		return
	}
	switch r.Method {
	case http.MethodGet:
		book, err := h.resolveBook(r.Context(), bookID)
		if err != nil {
			h.writeReaderToolStoreError(w, r, err)
			return
		}
		if r.URL.Query().Get("view") == "all" {
			items, err := h.store.CurrentChapterNotes(r.Context(), bookID, book.FileVersion)
			if err != nil {
				h.writeReaderToolStoreError(w, r, err)
				return
			}
			writeReaderData(w, 200, map[string]any{"fileVersion": book.FileVersion, "items": items})
			return
		}
		items, err := h.store.CurrentChapterFavorites(r.Context(), bookID, book.FileVersion)
		if err != nil {
			h.writeReaderToolStoreError(w, r, err)
			return
		}
		writeReaderData(w, http.StatusOK, map[string]any{"fileVersion": book.FileVersion, "items": items})
	case http.MethodPut:
		h.mutation(http.HandlerFunc(h.putChapterFavorite)).ServeHTTP(w, r)
	default:
		w.Header().Set("Allow", "GET, PUT")
		writeReaderError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
	}
}

func (h *ReaderDataHandlers) putChapterFavorite(w http.ResponseWriter, r *http.Request) {
	var input chapterFavoriteInput
	if !readToolJSON(w, r, &input) {
		return
	}
	var expected *store.ChapterState
	var desired store.ChapterState
	switch {
	case input.Expected != nil || input.Desired != nil:
		e, d := input.Expected, input.Desired
		if input.Saved != nil || e == nil || d == nil || e.ID == nil || *e.ID < 0 || e.Saved == nil || e.Note == nil || d.Saved == nil || d.Note == nil {
			h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
			return
		}
		note, ok := readingNote(*d.Note)
		if !ok {
			h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
			return
		}
		expected = &store.ChapterState{ID: *e.ID, Saved: *e.Saved, Note: *e.Note}
		desired = store.ChapterState{Saved: *d.Saved, Note: note}
	case input.Saved != nil:
		desired.Saved = *input.Saved
	default:
		h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
		return
	}
	if !validReaderSHA256(input.FileVersion) {
		h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
		return
	}
	book, err := h.resolveBook(r.Context(), r.PathValue("bookId"))
	if err != nil || book.FileVersion != input.FileVersion {
		if err == nil {
			err = store.ErrReadingFileVersion
		}
		h.writeReaderToolStoreError(w, r, err)
		return
	}
	var target store.ChapterFavorite
	switch {
	case book.Format == "epub" && input.Source == epubChapterSource && input.Locator == nil && len(input.Titles) == 0:
		target, _, err = h.epubChapterTarget(r.Context(), book, input.Path)
	case book.Format == "pdf" && input.Source == pdfChapterSource:
		path, ok := validatedChapterPath(input.Path, 8, 500)
		if !ok || input.Locator == nil || !book.allowsPage(input.Locator.Page) ||
			!spatialChapterPoint(input.Locator.Left) || !spatialChapterPoint(input.Locator.Top) ||
			len(input.Titles) != len(path) || !validSectionTitles(input.Titles, 8) {
			err = store.ErrReaderInvalidInput
			break
		}
		locator, _ := json.Marshal(input.Locator)
		target = store.ChapterFavorite{BookID: book.BookID, FileVersion: book.FileVersion,
			Source: input.Source, Path: path, Titles: input.Titles, Locator: locator}
	default:
		err = store.ErrReaderInvalidInput
	}
	if err != nil {
		h.writeReaderToolStoreError(w, r, err)
		return
	}
	item, err := h.store.ChangeChapter(r.Context(), target, expected, desired)
	if err != nil {
		h.writeReaderToolStoreError(w, r, err)
		return
	}
	writeReaderData(w, http.StatusOK, item)
}

func (h *ReaderDataHandlers) handleChapterFavoriteItem(w http.ResponseWriter, r *http.Request) {
	bookID := r.PathValue("bookId")
	id, err := strconv.ParseInt(r.PathValue("chapterId"), 10, 64)
	if !validReaderID(bookID) || err != nil || id < 1 {
		h.writeReaderToolStoreError(w, r, store.ErrBookNotFound)
		return
	}
	switch r.Method {
	case http.MethodGet:
		item, err := h.store.GetChapterFavorite(r.Context(), bookID, id)
		if err != nil {
			h.writeReaderToolStoreError(w, r, err)
			return
		}
		writeReaderData(w, http.StatusOK, item)
	case http.MethodPut:
		h.mutation(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h.updateChapterFavorite(w, r, bookID, id)
		})).ServeHTTP(w, r)
	default:
		w.Header().Set("Allow", "GET, PUT")
		writeReaderError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
	}
}

func (h *ReaderDataHandlers) updateChapterFavorite(w http.ResponseWriter, r *http.Request, bookID string, id int64) {
	var change chapterFavoriteChange
	if !readToolJSON(w, r, &change) {
		return
	}
	if (change.Saved == nil) == (change.Note == nil) {
		h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
		return
	}
	if change.Note != nil {
		value, ok := readingNote(*change.Note)
		if !ok {
			h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
			return
		}
		change.Note = &value
	}
	item, err := h.store.UpdateChapterFavorite(r.Context(), bookID, id, change.Saved, change.Note)
	if err != nil {
		h.writeReaderToolStoreError(w, r, err)
		return
	}
	writeReaderData(w, http.StatusOK, item)
}

func (h *ReaderDataHandlers) handleReadingEntries(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeReaderError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		return
	}
	query := r.URL.Query()
	bookID, view := query.Get("bookId"), query.Get("view")
	all := view == "all"
	tag := strings.TrimSpace(query.Get("tag"))
	if tag != "" && !validTag(tag) {
		h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
		return
	}
	search := strings.TrimSpace(query.Get("q"))
	if bookID != "" && !validReaderID(bookID) || !utf8.ValidString(search) || utf8.RuneCountInString(search) > 500 || view != "" && !all {
		h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
		return
	}
	var before int64
	if query.Has("before") {
		id, side, found := strings.Cut(query.Get("before"), ":")
		parsed, err := strconv.ParseInt(id, 10, 64)
		if !found || err != nil || parsed < 1 || side != "chapter" && side != "selection" && side != "seq" {
			h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
			return
		}
		before = parsed
		if side != "seq" {
			before, err = h.store.LegacyReadingSequence(r.Context(), side, parsed)
			if err != nil {
				h.writeReaderToolStoreError(w, r, err)
				return
			}
		}
	}
	if all && bookID != "" {
		if _, err := h.resolveBook(r.Context(), bookID); err != nil {
			h.writeReaderToolStoreError(w, r, err)
			return
		}
	}
	const limit = 100
	filter := store.EntryFilter{BookID: bookID, All: all, Search: search, Tag: tag, Color: query.Get("color"), Type: query.Get("type")}
	if filter.Color != "" && !validAnnotationColor(filter.Color) || filter.Type != "" && filter.Type != "chapter" && filter.Type != "note" && filter.Type != "saved" && filter.Type != "highlight" {
		h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
		return
	}
	items, err := h.store.ListReadingEntries(r.Context(), filter, before, limit+1)
	if err != nil {
		h.writeReaderToolStoreError(w, r, err)
		return
	}
	var next *string
	if len(items) > limit {
		items = items[:limit]
		last := items[limit-1]
		value := strconv.FormatInt(last.Sequence, 10) + ":seq"
		next = &value
	}
	result := map[string]any{"items": items, "next": next}
	if before == 0 {
		counts, err := h.store.CountReadingEntries(r.Context(), filter)
		if err != nil {
			h.writeReaderToolStoreError(w, r, err)
			return
		}
		result["counts"] = counts
		books, err := h.store.ListReadingEntryBooks(r.Context(), all, tag)
		if err != nil {
			h.writeReaderToolStoreError(w, r, err)
			return
		}
		result["books"] = books
	}
	writeReaderData(w, http.StatusOK, result)
}
