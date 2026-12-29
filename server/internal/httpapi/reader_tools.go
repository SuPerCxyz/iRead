package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"iread/server/internal/reader/progress"
	"iread/server/internal/store"
)

type annotationToggle struct {
	Field string `json:"field"`
	Value *bool  `json:"value"`
}

func (t annotationToggle) valid() bool {
	return t.Value != nil && (t.Field == "highlighted" || t.Field == "saved")
}

func validAnnotationColor(color string) bool {
	switch color {
	case "yellow", "green", "blue", "pink":
		return true
	}
	return false
}

type annotationFields struct {
	Color       *string `json:"color"`
	ID          *int64  `json:"id"`
	Highlighted *bool   `json:"highlighted"`
	Saved       *bool   `json:"saved"`
	Note        *string `json:"note"`
}

func (v *annotationFields) parse(expected bool) (*store.AnnotationState, bool) {
	if v == nil || v.Highlighted == nil || v.Saved == nil || v.Note == nil || expected != (v.ID != nil) {
		return nil, false
	}
	note, ok := readingNote(*v.Note)
	if !ok {
		return nil, false
	}
	state := &store.AnnotationState{Highlighted: *v.Highlighted, Saved: *v.Saved, Note: note}
	if v.Color != nil {
		if !validAnnotationColor(*v.Color) {
			return nil, false
		}
		state.Color = *v.Color
	}
	if expected {
		state.ID = *v.ID
		if state.ID < 0 || state.ID == 0 && (state.Highlighted || state.Saved || state.Note != "") {
			return nil, false
		}
	}
	return state, true
}

type annotationInput struct {
	Expected *annotationFields `json:"expected"`
	Desired  *annotationFields `json:"desired"`
	annotationWrite
	FileVersion    string           `json:"fileVersion"`
	LocatorType    string           `json:"locatorType"`
	LocatorPayload json.RawMessage  `json:"locatorPayload"`
	Rects          []annotationRect `json:"rects"`
	Quote          string           `json:"quote"`
	SectionPath    []*int           `json:"sectionPath"`
	SectionTitles  []string         `json:"sectionTitles"`
}

func (t annotationInput) change() (store.ReadingAnnotationChange, bool) {
	if t.Expected == nil && t.Desired == nil {
		change, ok := t.annotationWrite.change()
		return change, ok && change.Field != "color"
	}
	old, ok := t.Expected.parse(true)
	desired, valid := t.Desired.parse(false)
	return store.ReadingAnnotationChange{Expected: old, Desired: desired}, ok && valid && t.Color == nil && t.Note == nil && t.Field == "" && t.Value == nil
}

type annotationWrite struct {
	Color *string `json:"color"`
	annotationToggle
	Note *string `json:"note"`
}

func (t annotationWrite) change() (store.ReadingAnnotationChange, bool) {
	if t.Color != nil {
		if !validAnnotationColor(*t.Color) || t.Note != nil {
			return store.ReadingAnnotationChange{}, false
		}
		if t.Field == "" && t.Value == nil {
			return store.ReadingAnnotationChange{Field: "color", Color: *t.Color}, true
		}
		if t.valid() && t.Field == "highlighted" && *t.Value {
			return store.ReadingAnnotationChange{Field: t.Field, Value: true, Color: *t.Color}, true
		}
		return store.ReadingAnnotationChange{}, false
	}
	if t.Note != nil {
		note, ok := readingNote(*t.Note)
		return store.ReadingAnnotationChange{Field: "note", Note: note}, ok && t.Field == "" && t.Value == nil
	}
	if !t.valid() {
		return store.ReadingAnnotationChange{}, false
	}
	return store.ReadingAnnotationChange{Field: t.Field, Value: *t.Value}, true
}

type annotationRect struct {
	Page   int     `json:"page"`
	Left   float64 `json:"left"`
	Bottom float64 `json:"bottom"`
	Right  float64 `json:"right"`
	Top    float64 `json:"top"`
}

func (r annotationRect) valid() bool {
	return r.Page >= 1 && r.Page <= 1_000_000 && r.Left >= -1_000_000 && r.Bottom >= -1_000_000 &&
		r.Right <= 1_000_000 && r.Top <= 1_000_000 && r.Left < r.Right && r.Bottom < r.Top
}

func (book ReaderBookRef) allowsPage(page int) bool {
	return page >= 1 && page <= 1_000_000 && (book.PageCount == 0 || int64(page) <= book.PageCount)
}

func readToolJSON(w http.ResponseWriter, r *http.Request, target any) bool {
	body, ok := readReaderJSON(w, r)
	if !ok {
		return false
	}
	if !utf8.Valid(body) || decodeStrictJSON(body, target) != nil {
		writeReaderError(w, r, http.StatusBadRequest, "invalid_request", "请求参数无效", nil)
		return false
	}
	return true
}

func (h *ReaderDataHandlers) writeReaderToolStoreError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, store.ErrAnnotationConflict):
		writeReaderError(w, r, http.StatusConflict, "annotation_conflict", "服务器上的标注已更改，请比较后再保存", nil)
	case errors.Is(err, store.ErrBookNotFound):
		writeReaderError(w, r, http.StatusNotFound, "not_found", "书籍或标注不存在", nil)
	case errors.Is(err, store.ErrReadingFileVersion):
		writeReaderError(w, r, http.StatusConflict, "file_version_conflict", "原件版本已变化，请重新加载", nil)
	case errors.Is(err, store.ErrReaderInvalidInput):
		writeReaderError(w, r, http.StatusBadRequest, "invalid_request", "阅读数据超出范围或与当前书籍不一致", nil)
	default:
		h.internalError(w, r, "读取或保存阅读工具数据失败", err)
	}
}

func (h *ReaderDataHandlers) handleBookAnnotations(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("bookId")
	if !validReaderID(id) {
		h.writeReaderToolStoreError(w, r, store.ErrBookNotFound)
		return
	}
	switch r.Method {
	case http.MethodGet:
		if _, err := h.resolveBook(r.Context(), id); err != nil {
			h.writeReaderToolStoreError(w, r, err)
			return
		}
		h.listAnnotations(w, r, id, false)
	case http.MethodPut:
		h.mutation(http.HandlerFunc(h.putAnnotation)).ServeHTTP(w, r)
	default:
		w.Header().Set("Allow", "GET, PUT")
		writeReaderError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
	}
}

func (h *ReaderDataHandlers) handleExcerpts(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeReaderError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		return
	}
	bookID := r.URL.Query().Get("bookId")
	if bookID != "" && !validReaderID(bookID) {
		writeReaderError(w, r, http.StatusBadRequest, "invalid_request", "书籍筛选无效", nil)
		return
	}
	h.listAnnotations(w, r, bookID, true)
}

func (h *ReaderDataHandlers) listAnnotations(w http.ResponseWriter, r *http.Request, bookID string, savedOnly bool) {
	values := r.URL.Query()
	var before int64
	if values.Has("before") {
		value, err := strconv.ParseInt(values.Get("before"), 10, 64)
		if err != nil || value < 1 {
			writeReaderError(w, r, http.StatusBadRequest, "invalid_request", "分页位置无效", nil)
			return
		}
		before = value
	}
	var filter store.AnnotationFilter
	for _, k := range []string{"id", "page", "spineIndex"} {
		if !values.Has(k) {
			continue
		}
		v, err := strconv.ParseInt(values.Get(k), 10, 64)
		if savedOnly || len(values[k]) != 1 || err != nil || v < 0 || v == 0 && k != "spineIndex" || filter != (store.AnnotationFilter{}) {
			h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
			return
		}
		switch k {
		case "id":
			filter.ID = v
		case "page":
			filter.Page = v
		case "spineIndex":
			filter.SpineIndex = &v
		}
	}
	const limit = 100
	items, err := h.store.ListReadingAnnotations(r.Context(), bookID, savedOnly, before, limit+1, filter)
	if err != nil {
		h.writeReaderToolStoreError(w, r, err)
		return
	}
	var next *int64
	if len(items) > limit {
		items = items[:limit]
		next = &items[limit-1].ID
	}
	result := map[string]any{"items": items, "next": next}
	if savedOnly && before == 0 {
		books, err := h.store.ListExcerptBooks(r.Context())
		if err != nil {
			h.writeReaderToolStoreError(w, r, err)
			return
		}
		result["books"] = books
	}
	writeReaderData(w, http.StatusOK, result)
}

func (h *ReaderDataHandlers) putAnnotation(w http.ResponseWriter, r *http.Request) {
	var input annotationInput
	if !readToolJSON(w, r, &input) {
		return
	}
	change, validChange := input.change()
	if !validChange || !validReaderSHA256(input.FileVersion) ||
		input.LocatorType != "comic-page" && strings.TrimSpace(input.Quote) == "" || len(input.Quote) > 32*1024 || strings.ContainsRune(input.Quote, 0) ||
		len(input.LocatorPayload) > 16*1024 || len(input.Rects) > 512 {
		writeReaderError(w, r, http.StatusBadRequest, "invalid_request", "标注选区或状态无效", nil)
		return
	}

	book, err := h.resolveBook(r.Context(), r.PathValue("bookId"))
	if err != nil {
		h.writeReaderToolStoreError(w, r, err)
		return
	}
	if book.FileVersion != input.FileVersion {
		h.writeReaderToolStoreError(w, r, store.ErrReadingFileVersion)
		return
	}
	comic := (book.Format == "cbz" || book.Format == "cbr") && input.LocatorType == "comic-page"
	valid := comic && len(input.Rects) == 0 || book.Format == "epub" && input.LocatorType == "epub-cfi" && len(input.Rects) == 0 ||
		book.Format == "pdf" && input.LocatorType == "pdf-page" && len(input.Rects) > 0
	for _, rect := range input.Rects {
		valid = valid && rect.valid()
	}
	if !valid {
		writeReaderError(w, r, http.StatusUnprocessableEntity, "unsupported_locator", "此格式不支持该选区", nil)
		return
	}
	payload, err := progress.ValidateLocation(book.Format, input.LocatorType, input.LocatorPayload)
	if err != nil {
		writeReaderValidation(w, r, err)
		return
	}
	// EPUB 范围 CFI 和 PDF 绝对页坐标作为身份，渲染用的页内位置不参与去重。
	var identity []byte
	var sectionTitles []string
	if comic {
		var anchor struct {
			Page int `json:"page"`
		}
		if json.Unmarshal(payload, &anchor) != nil || book.PageCount <= 0 || !book.allowsPage(anchor.Page) || len(input.SectionPath) > 0 || len(input.SectionTitles) > 0 || change.Field == "highlighted" || change.Desired != nil && change.Desired.Highlighted {
			h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
			return
		}
		identity, _ = json.Marshal(anchor)
		input.Quote = fmt.Sprintf("第 %d 页", anchor.Page)
		input.Rects = []annotationRect{}
	} else if book.Format == "epub" {
		var anchor struct {
			SpineIndex int    `json:"spineIndex"`
			CFI        string `json:"cfi"`
		}
		if err := json.Unmarshal(payload, &anchor); err != nil {
			writeReaderValidation(w, r, err)
			return
		}
		identity, _ = json.Marshal(anchor)
		if len(input.SectionTitles) > 0 {
			h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
			return
		}
		if len(input.SectionPath) > 0 {
			target, locator, err := h.epubChapterTarget(r.Context(), book, input.SectionPath)
			if err != nil || locator.SpineIndex != anchor.SpineIndex {
				h.writeReaderToolStoreError(w, r, errOrInvalidReader(err))
				return
			}
			sectionTitles = target.Titles
		}
	} else {
		var anchor struct {
			Page int `json:"page"`
		}
		if json.Unmarshal(payload, &anchor) != nil || !book.allowsPage(anchor.Page) {
			h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
			return
		}
		anchored := false
		for _, rect := range input.Rects {
			if !book.allowsPage(rect.Page) {
				h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
				return
			}
			anchored = anchored || rect.Page == anchor.Page
		}
		if !anchored {
			h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
			return
		}
		identity, _ = json.Marshal(input.Rects)
		if len(input.SectionPath) > 0 || !validSectionTitles(input.SectionTitles, 8) {
			h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
			return
		}
		sectionTitles = input.SectionTitles
	}
	hash := sha256.Sum256(identity)
	rects, _ := json.Marshal(input.Rects)
	item, err := h.store.SetReadingAnnotation(r.Context(), book.BookID, book.FileVersion, hex.EncodeToString(hash[:]),
		store.ReadingAnnotation{LocatorType: input.LocatorType, LocatorPayload: payload, Rects: rects, Quote: input.Quote, SectionTitles: sectionTitles}, change)
	if err != nil {
		h.writeReaderToolStoreError(w, r, err)
		return
	}
	writeReaderData(w, http.StatusOK, item)
}

func (h *ReaderDataHandlers) handleAnnotationItem(w http.ResponseWriter, r *http.Request) {
	bookID := r.PathValue("bookId")
	id, err := strconv.ParseInt(r.PathValue("annotationId"), 10, 64)
	if !validReaderID(bookID) || err != nil || id < 1 {
		h.writeReaderToolStoreError(w, r, store.ErrBookNotFound)
		return
	}
	if r.Method != http.MethodPut {
		w.Header().Set("Allow", "PUT")
		writeReaderError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		return
	}
	h.mutation(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var input annotationWrite
		if !readToolJSON(w, r, &input) {
			return
		}
		change, valid := input.change()
		if !valid {
			writeReaderError(w, r, http.StatusBadRequest, "invalid_request", "标注状态无效", nil)
			return
		}
		item, err := h.store.SetReadingAnnotationByID(r.Context(), bookID, id, change)
		if err != nil {
			h.writeReaderToolStoreError(w, r, err)
			return
		}
		writeReaderData(w, http.StatusOK, item)
	})).ServeHTTP(w, r)
}

type coverageInput struct {
	FileVersion string                 `json:"fileVersion"`
	Total       int                    `json:"total"`
	Ranges      [][]int                `json:"ranges"`
	Sections    []store.ReadingSection `json:"sections"`
}

func (h *ReaderDataHandlers) handleReadingCoverage(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("bookId")
	if !validReaderID(id) {
		h.writeReaderToolStoreError(w, r, store.ErrBookNotFound)
		return
	}
	switch r.Method {
	case http.MethodGet:
		result, err := h.store.GetReadingCoverage(r.Context(), id)
		if err != nil {
			h.writeReaderToolStoreError(w, r, err)
			return
		}
		writeReaderData(w, http.StatusOK, result)
	case http.MethodPut:
		h.mutation(http.HandlerFunc(h.putReadingCoverage)).ServeHTTP(w, r)
	default:
		w.Header().Set("Allow", "GET, PUT")
		writeReaderError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
	}
}

func (h *ReaderDataHandlers) putReadingCoverage(w http.ResponseWriter, r *http.Request) {
	var input coverageInput
	if !readToolJSON(w, r, &input) {
		return
	}
	valid := validReaderSHA256(input.FileVersion) && input.Total >= 1 && input.Total <= 1_000_000 &&
		len(input.Ranges) <= 2048 && len(input.Sections) <= 4096 && (len(input.Ranges) > 0 || len(input.Sections) > 0)
	for _, interval := range input.Ranges {
		valid = valid && len(interval) == 2 && interval[0] >= 1 && interval[0] <= interval[1] && interval[1] <= input.Total
	}
	for _, section := range input.Sections {
		valid = valid && section.Page >= 1 && section.Page <= input.Total && len(section.Titles) > 0 && len(section.Titles) <= 16
		for _, title := range section.Titles {
			valid = valid && strings.TrimSpace(title) != "" && len(title) <= 2000 && !strings.ContainsRune(title, 0)
		}
	}
	if !valid {
		h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
		return
	}
	book, err := h.resolveBook(r.Context(), r.PathValue("bookId"))
	if err != nil {
		h.writeReaderToolStoreError(w, r, err)
		return
	}
	if book.FileVersion != input.FileVersion {
		h.writeReaderToolStoreError(w, r, store.ErrReadingFileVersion)
		return
	}
	if book.Format != "epub" && book.PageCount > 0 && int64(input.Total) != book.PageCount {
		h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
		return
	}
	data := store.ReadingCoverage{FileVersion: input.FileVersion, Total: input.Total, Sections: input.Sections}
	for _, interval := range input.Ranges {
		data.Ranges = append(data.Ranges, store.ReadingRange{interval[0], interval[1]})
	}
	result, err := h.store.MergeReadingCoverage(r.Context(), r.PathValue("bookId"), data)
	if err != nil {
		h.writeReaderToolStoreError(w, r, err)
		return
	}
	writeReaderData(w, http.StatusOK, result)
}
