package library

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"iread/server/internal/bookfiles"
	"iread/server/internal/formats"
	"iread/server/internal/reader/document"
	"iread/server/internal/reader/epub"
	"iread/server/internal/store"
)

type SearchStatus struct {
	Running bool `json:"running"`
	Checked int  `json:"checked"`
	Total   int  `json:"total"`
	Indexed int  `json:"indexed"`
	Pending int  `json:"pending"`
	Failed  int  `json:"failed"`
	Skipped int  `json:"skipped"`
}

type searchIndexer struct {
	sync.Mutex
	status SearchStatus
	cancel context.CancelFunc
	closed bool
	done   sync.WaitGroup
}

func (s *Service) SearchStatus(ctx context.Context) (SearchStatus, error) {
	indexed, pending, err := s.store.SearchCounts(ctx)
	s.search.Lock()
	status := s.search.status
	s.search.Unlock()
	status.Indexed, status.Pending = indexed, pending
	return status, err
}

func (s *Service) StartSearch(ctx context.Context) *Error {
	ids, err := s.store.PendingSearchBooks(ctx)
	if err != nil {
		return newError(500, "internal_error", "不能读取待索引书籍")
	}
	index := &s.search
	index.Lock()
	defer index.Unlock()
	if index.closed || index.status.Running {
		return newError(409, "search_busy", "索引任务尚未结束")
	}
	background, cancel := context.WithCancel(context.Background())
	index.status = SearchStatus{Running: true, Total: len(ids)}
	index.cancel = cancel
	index.done.Add(1)
	go func() {
		defer index.done.Done()
		defer cancel()
		defer func() { index.Lock(); index.status.Running = false; index.Unlock() }()
		for _, id := range ids {
			if background.Err() != nil {
				return
			}
			task, finish := context.WithTimeout(background, 2*time.Minute)
			empty, err := s.indexText(task, id)
			finish()
			index.Lock()
			index.status.Checked++
			if err != nil {
				index.status.Failed++
			} else if empty {
				index.status.Skipped++
			}
			index.Unlock()
		}
	}()
	return nil
}

func (s *Service) StopSearch() {
	i := &s.search
	i.Lock()
	i.closed = true
	if i.cancel != nil {
		i.cancel()
	}
	i.Unlock()
	i.done.Wait()
}

const maxIndexedBytes = 32 << 20

type textCollector struct {
	bytes    int
	passages []store.SearchPassage
}

func (c *textCollector) add(kind string, number int, text string) error {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil
	}
	c.bytes += len(text)
	if c.bytes > maxIndexedBytes || len(c.passages) >= 200000 || !utf8.ValidString(text) {
		return errors.New("索引文本超出限制或编码无效")
	}
	c.passages = append(c.passages, store.SearchPassage{Kind: kind, Number: number, Content: text})
	return nil
}

func (s *Service) indexText(ctx context.Context, id string) (bool, error) {
	source, err := s.store.GetBookSource(ctx, id)
	if err != nil {
		return false, err
	}
	var collected textCollector
	switch source.Format {
	case "epub", "mobi", "azw3", "fb2", "fb2.zip":
		err = collected.collectEPUB(ctx, s.booksDir, source)
	case "pdf", "md", "txt":
		file, _, openErr := bookfiles.Open(s.booksDir, source.StorageRelPath)
		if openErr != nil {
			return false, openErr
		}
		defer file.Close()
		if source.Format == "pdf" {
			err = collected.collectPDF(ctx, file)
		} else {
			sourceText, readErr := formats.ReadDocumentText(ctx, file)
			if readErr != nil {
				return false, readErr
			}
			line := 1
			normalized := strings.ReplaceAll(strings.ReplaceAll(string(sourceText), "\r\n", "\n"), "\r", "\n")
			for part := range strings.SplitSeq(normalized, "\n") {
				if err := collected.add("line", line, part); err != nil {
					return false, err
				}
				line++
			}
		}
	default:
		file, _, openErr := document.Open(s.cacheDir, id, source.SHA256, source.IndexVersion)
		if openErr != nil {
			return false, openErr
		}
		defer file.Close()
		err = collected.collectPDF(ctx, file)
	}
	if err != nil {
		return false, err
	}
	return len(collected.passages) == 0, s.store.ReplaceSearchIndex(ctx, source, collected.passages)
}

type limitedText struct{ raw bytes.Buffer }

func (b *limitedText) Write(p []byte) (int, error) {
	if len(p) > maxIndexedBytes-b.raw.Len() {
		return 0, errors.New("文本过大")
	}
	return b.raw.Write(p)
}

func (c *textCollector) collectPDF(ctx context.Context, file *os.File) error {
	var raw limitedText
	cmd := exec.CommandContext(ctx, "pdftotext", "-enc", "UTF-8", "-", "-")
	cmd.Stdin = file
	cmd.Stdout = &raw
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "LANG=C.UTF-8"}
	if err := cmd.Run(); err != nil {
		return err
	}
	page := 1
	for part := range strings.SplitSeq(raw.raw.String(), "\f") {
		if err := c.add("page", page, part); err != nil {
			return err
		}
		page++
	}
	return nil
}

func (c *textCollector) collectEPUB(ctx context.Context, booksDir string, source store.BookSource) error {
	builder, err := epub.NewBuilder(booksDir)
	if err != nil {
		return err
	}
	defer builder.ReleaseNative()
	input := epub.Source{BookID: source.BookID, FileVersion: source.SHA256, Format: epub.FormatEPUB, StorageRelPath: source.StorageRelPath, IndexVersion: source.IndexVersion, ByteSize: source.ByteSize}
	manifest, err := builder.Build(ctx, input)
	if err != nil {
		return err
	}
	for _, entry := range manifest.FormatData.Spine {
		if err := ctx.Err(); err != nil {
			return err
		}
		reader, err := builder.OpenResource(ctx, input, manifest, entry.ResourceID)
		if err != nil {
			return err
		}
		text, err := chapterText(reader)
		reader.Close()
		if err != nil {
			return err
		}
		if err := c.add("chapter", entry.Index+1, text); err != nil {
			return err
		}
	}
	return nil
}

func chapterText(input io.Reader) (string, error) {
	decoder := xml.NewDecoder(input)
	decoder.Strict = false
	decoder.Entity = xml.HTMLEntity
	var result strings.Builder
	for {
		token, err := decoder.Token()
		if err == io.EOF {
			return result.String(), nil
		}
		if err != nil {
			return "", err
		}
		switch chunk := token.(type) {
		case xml.StartElement:
			switch strings.ToLower(chunk.Name.Local) {
			case "script", "style", "head", "noscript":
				if err := decoder.Skip(); err != nil {
					return "", err
				}
			case "p", "br", "div", "h1", "h2", "h3", "h4", "li", "tr":
				result.WriteByte(' ')
			}
		case xml.CharData:
			if len(chunk) > maxIndexedBytes-result.Len() {
				return "", errors.New("章节过大")
			}
			result.Write(chunk)
		}
	}
}
