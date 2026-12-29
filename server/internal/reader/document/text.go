package document

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sort"
	"unicode/utf8"

	"iread/server/internal/formats"
)

const (
	textWindowBytes = 16 << 10
	textWindowLines = 192
	textRecordSize  = 16
	textIndexDir    = "text-v1"
	maxTextOffsets  = (formats.MaxDocumentTextBytes + 1) * 4
	maxTextRecords  = 64 << 10
	maxMarkdownSize = 64 << 20
)

var (
	ErrTextTarget  = errors.New("text preview position is outside the document")
	ErrTextCache   = errors.New("text preview cache is unavailable")
	errTextCorrupt = errors.New("text preview cache is corrupt")
)

type TextTarget struct {
	Mode   string
	Number int
}

type TextWindow struct {
	Chunk     int    `json:"chunk"`
	Chunks    int    `json:"chunks"`
	Lines     int    `json:"lines"`
	FirstLine int    `json:"firstLine"`
	LastLine  int    `json:"lastLine"`
	Content   string `json:"content"`
}

type TextExcerpt struct {
	Line    int    `json:"line"`
	Text    string `json:"text"`
	Clipped bool   `json:"clipped"`
}

// TextPreviews shares a bounded builder across authenticated text reads.
type TextPreviews struct {
	building chan struct{}
}

func NewTextPreviews() *TextPreviews {
	return &TextPreviews{building: make(chan struct{}, 1)}
}

type textRecord struct {
	offset, size, first, last uint32
}

type textIndex struct {
	source, lines, records, content *os.File
	lineCount, chunkCount           int
}

func (t *textIndex) close() {
	for _, file := range []*os.File{t.source, t.lines, t.records, t.content} {
		if file != nil {
			file.Close()
		}
	}
}

func openTextIndex(cacheDir, path string, markdown bool) (*textIndex, error) {
	root, err := os.OpenRoot(cacheDir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	var t textIndex
	open := func(name string, limit int64) (*os.File, int64, error) {
		file, err := root.Open(filepath.Join(path, name))
		if err != nil {
			return nil, 0, err
		}
		info, err := file.Stat()
		if err != nil {
			file.Close()
			return nil, 0, err
		}
		if !info.Mode().IsRegular() || info.Size() > limit {
			file.Close()
			return nil, 0, ErrTextCache
		}
		return file, info.Size(), nil
	}
	var lines, chunks int64
	if t.source, _, err = open("source", formats.MaxDocumentTextBytes*2); err == nil {
		t.lines, lines, err = open("lines", maxTextOffsets)
	}
	if err == nil {
		t.records, chunks, err = open("index", textRecordSize*maxTextRecords)
	}
	if err == nil && markdown {
		t.content, _, err = open("markup", maxMarkdownSize)
	}
	if err != nil {
		t.close()
		return nil, err
	}
	if lines%4 != 0 || chunks == 0 || chunks%textRecordSize != 0 {
		t.close()
		return nil, ErrTextCache
	}
	t.lineCount, t.chunkCount = int(lines/4), int(chunks/textRecordSize)
	return &t, nil
}

func (p *TextPreviews) index(ctx context.Context, cacheDir, bookID, fileVersion string, indexVersion int64, markdown bool, corrupt os.FileInfo, open func() (*os.File, error)) (*textIndex, error) {
	path, valid := previewDir(bookID, fileVersion, indexVersion)
	if !valid || cacheDir == "" {
		return nil, ErrTextCache
	}
	path = filepath.Join(path, textIndexDir)
	canBuild := func(err error) bool {
		return errors.Is(err, os.ErrNotExist) || errors.Is(err, ErrTextCache) || errors.Is(err, errTextCorrupt)
	}
	readIndex := func() (*textIndex, error) {
		cached, err := openTextIndex(cacheDir, path, markdown)
		if err != nil || corrupt == nil {
			return cached, err
		}
		info, err := cached.records.Stat()
		if err == nil && !os.SameFile(corrupt, info) {
			return cached, nil
		}
		cached.close()
		if err != nil {
			return nil, err
		}
		return nil, errTextCorrupt
	}
	if cached, err := readIndex(); err == nil {
		return cached, nil
	} else if !canBuild(err) {
		return nil, err
	}
	select {
	case p.building <- struct{}{}:
		defer func() { <-p.building }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if cached, err := readIndex(); err == nil {
		return cached, nil
	} else if !canBuild(err) {
		return nil, err
	}
	source, err := open()
	if err != nil {
		return nil, err
	}
	defer source.Close()
	if err := buildTextIndex(ctx, filepath.Join(cacheDir, path), source, markdown); err != nil {
		return nil, err
	}
	return openTextIndex(cacheDir, path, markdown)
}

// Read does not decode or parse the source again once its derived index exists.
func (p *TextPreviews) Read(ctx context.Context, cacheDir, bookID, fileVersion string, indexVersion int64, markdown bool, target TextTarget, open func() (*os.File, error)) (any, error) {
	t, err := p.index(ctx, cacheDir, bookID, fileVersion, indexVersion, markdown, nil, open)
	if err != nil {
		return nil, err
	}
	part, err := t.read(target)
	var corrupt os.FileInfo
	if errors.Is(err, errTextCorrupt) && ctx.Err() == nil {
		corrupt, _ = t.records.Stat()
	}
	if corrupt == nil {
		t.close()
		return part, err
	}
	// Keep the old inode open so a concurrent successful rebuild cannot reuse it.
	defer t.close()
	rebuilt, err := p.index(ctx, cacheDir, bookID, fileVersion, indexVersion, markdown, corrupt, open)
	if err != nil {
		return nil, err
	}
	defer rebuilt.close()
	return rebuilt.read(target)
}

func (t *textIndex) read(target TextTarget) (any, error) {
	if target.Mode == "excerpt" {
		return t.excerpt(target.Number)
	}
	return t.window(target)
}

func readIndexBytes(file *os.File, bytes []byte, offset int64) error {
	_, err := file.ReadAt(bytes, offset)
	if errors.Is(err, io.EOF) {
		return errTextCorrupt
	}
	return err
}

func buildTextIndex(ctx context.Context, target string, original io.Reader, markdown bool) error {
	source, err := formats.ReadDocumentText(ctx, original)
	if err != nil {
		return err
	}
	lines := textLineOffsets(source)
	if err := ctx.Err(); err != nil {
		return err
	}
	parent := filepath.Dir(target)
	if err := os.MkdirAll(parent, 0o700); err != nil {
		return err
	}
	work, err := os.MkdirTemp(parent, ".text-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)
	if err := os.WriteFile(filepath.Join(work, "source"), source, 0o600); err != nil {
		return err
	}
	if err := writeTextBinary(filepath.Join(work, "lines"), lines); err != nil {
		return err
	}
	var records []textRecord
	if !markdown {
		records = plainTextWindows(source, lines)
	} else {
		file, err := os.OpenFile(filepath.Join(work, "markup"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err != nil {
			return err
		}
		records, err = markdownTextWindows(ctx, source, lines, file)
		closeErr := file.Close()
		if err != nil || closeErr != nil {
			return errors.Join(err, closeErr)
		}
	}
	if err := writeTextBinary(filepath.Join(work, "index"), records); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := os.RemoveAll(target); err != nil {
		return err
	}
	return os.Rename(work, target)
}

func writeTextBinary(path string, data any) error {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	// 逐块编码行偏移，避免为百万行文档再分配等长的完整缓冲区。
	if offsets, ok := data.([]uint32); ok {
		for len(offsets) > 0 {
			n := min(len(offsets), 16<<10)
			if err := binary.Write(file, binary.LittleEndian, offsets[:n]); err != nil {
				return errors.Join(err, file.Close())
			}
			offsets = offsets[n:]
		}
		return file.Close()
	}
	return errors.Join(binary.Write(file, binary.LittleEndian, data), file.Close())
}

func textLineOffsets(source []byte) []uint32 {
	if len(source) == 0 {
		return nil
	}
	lines := make([]uint32, 1, 1+bytes.Count(source, []byte{'\n'})+bytes.Count(source, []byte{'\r'})-bytes.Count(source, []byte{'\r', '\n'}))
	for i, c := range source {
		if c == '\n' || c == '\r' && (i+1 == len(source) || source[i+1] != '\n') {
			lines = append(lines, uint32(i+1))
		}
	}
	return lines
}

func sourceLine(lines []uint32, offset int) int {
	return sort.Search(len(lines), func(index int) bool { return int(lines[index]) > offset })
}

func textBoundary(source []byte, end int) int {
	for end < len(source) && end > 0 && (!utf8.RuneStart(source[end]) || source[end] == '\n' && source[end-1] == '\r') {
		end--
	}
	return end
}

func plainTextWindows(source []byte, lines []uint32) []textRecord {
	if len(source) == 0 {
		return []textRecord{{}}
	}
	var windows []textRecord
	for start := 0; start < len(source); {
		first := sourceLine(lines, start)
		end := textBoundary(source, min(start+textWindowBytes, len(source)))
		if boundary := sourceLine(lines, end); end < len(source) && boundary > first {
			end = int(lines[min(boundary, first+textWindowLines)-1])
		} else if end == len(source) && first+textWindowLines <= len(lines) {
			end = int(lines[first+textWindowLines-1])
		}
		last := sourceLine(lines, end-1)
		if end == len(source) {
			last = len(lines)
		}
		windows = append(windows, textRecord{uint32(start), uint32(end - start), uint32(first), uint32(last)})
		start = end
	}
	return windows
}

func (t *textIndex) record(chunk int) (textRecord, error) {
	if chunk < 0 || chunk >= t.chunkCount {
		return textRecord{}, ErrTextTarget
	}
	var raw [textRecordSize]byte
	if err := readIndexBytes(t.records, raw[:], int64(chunk*textRecordSize)); err != nil {
		return textRecord{}, err
	}
	record := textRecord{binary.LittleEndian.Uint32(raw[:4]), binary.LittleEndian.Uint32(raw[4:8]), binary.LittleEndian.Uint32(raw[8:12]), binary.LittleEndian.Uint32(raw[12:])}
	if record.size > textWindowBytes || record.first > record.last || record.last > uint32(t.lineCount) || record.first == 0 && t.lineCount != 0 {
		return textRecord{}, errTextCorrupt
	}
	return record, nil
}

func (t *textIndex) window(target TextTarget) (TextWindow, error) {
	chunk := target.Number
	if target.Mode == "line" {
		if target.Number < 1 || target.Number > max(t.lineCount, 1) {
			return TextWindow{}, ErrTextTarget
		}
		var err error
		chunk = sort.Search(t.chunkCount, func(i int) bool {
			record, readErr := t.record(i)
			if readErr != nil {
				err = readErr
				return true
			}
			return int(record.last) >= target.Number
		})
		if err != nil {
			return TextWindow{}, err
		}
		chunk = min(chunk, t.chunkCount-1)
	}
	record, err := t.record(chunk)
	if err != nil {
		return TextWindow{}, err
	}
	if target.Mode == "position" {
		return TextWindow{FirstLine: int(record.first), LastLine: int(record.last)}, nil
	}
	file := t.content
	if file == nil {
		file = t.source
	}
	value := make([]byte, record.size)
	if len(value) != 0 {
		if err := readIndexBytes(file, value, int64(record.offset)); err != nil {
			return TextWindow{}, err
		}
		if !utf8.Valid(value) {
			return TextWindow{}, errTextCorrupt
		}
	}
	return TextWindow{chunk, t.chunkCount, t.lineCount, int(record.first), int(record.last), string(value)}, nil
}

func (t *textIndex) excerpt(line int) (TextExcerpt, error) {
	if line < 1 || line > t.lineCount {
		return TextExcerpt{}, ErrTextTarget
	}
	var positions [8]byte
	amount := len(positions)
	if line == t.lineCount {
		amount = 4
	}
	if err := readIndexBytes(t.lines, positions[:amount], int64(line-1)*4); err != nil {
		return TextExcerpt{}, err
	}
	start := int64(binary.LittleEndian.Uint32(positions[:4]))
	end := int64(binary.LittleEndian.Uint32(positions[4:]))
	if amount == 4 {
		info, err := t.source.Stat()
		if err != nil {
			return TextExcerpt{}, err
		}
		end = info.Size()
	}
	if end < start {
		return TextExcerpt{}, errTextCorrupt
	}
	var ending [2]byte
	tail := ending[:min(2, end-start)]
	if len(tail) > 0 {
		if err := readIndexBytes(t.source, tail, end-int64(len(tail))); err != nil {
			return TextExcerpt{}, err
		}
		for i := len(tail) - 1; i >= 0 && (tail[i] == '\n' || tail[i] == '\r'); i-- {
			end--
		}
	}
	const excerptBytes = 4000
	length := min(end-start, excerptBytes)
	result := TextExcerpt{Line: line, Clipped: length < end-start}
	if length != 0 {
		value := make([]byte, length)
		if err := readIndexBytes(t.source, value, start); err != nil {
			return TextExcerpt{}, err
		}
		for limit := max(0, len(value)-utf8.UTFMax+1); result.Clipped && len(value) > limit && !utf8.Valid(value); {
			value = value[:len(value)-1]
		}
		if !utf8.Valid(value) {
			return TextExcerpt{}, errTextCorrupt
		}
		result.Text = string(value)
	}
	return result, nil
}
