// Package nativebook 直接从电子书原件读取正文，仅产生可重排章节和已校验图片。
package nativebook

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"html"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"strings"
)

const MaxSize = 64 << 20
const maxImage = 8 << 20
const chapterTarget = 96 << 10

var (
	ErrInvalid   = errors.New("invalid ebook")
	ErrProtected = errors.New("protected ebook")
	ErrLimit     = errors.New("ebook size limit")
	parseSlot    = make(chan struct{}, 1)
)

type Resource struct {
	Name, MediaType, Title string
	Data                   []byte
}
type Book struct {
	Title    string
	Authors  []string
	Chapters []Resource
	Images   map[string]Resource
	Cover    []byte
}

func Supported(format string) bool {
	switch format {
	case "mobi", "azw3", "fb2", "fb2.zip":
		return true
	}
	return false
}

func Format(name string) string {
	for _, ext := range []string{"mobi", "azw3", "fb2", "fb2.zip"} {
		if strings.HasSuffix(strings.ToLower(name), "."+ext) {
			return ext
		}
	}
	return ""
}

// Read 串行限制单次完整解析占用。用户请求按章节取回资源。
func Read(ctx context.Context, r io.ReaderAt, size int64, format string) (*Book, error) {
	if size <= 0 || size > MaxSize {
		return nil, ErrLimit
	}
	select {
	case parseSlot <- struct{}{}:
		defer func() { <-parseSlot }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	b := &builder{book: Book{Images: make(map[string]Resource)}}
	var err error
	switch format {
	case "fb2", "fb2.zip":
		err = b.readFB2(ctx, r, size, format == "fb2.zip")
	case "mobi", "azw3":
		err = b.readMOBI(ctx, r, size, format == "azw3")
	default:
		return nil, ErrInvalid
	}
	if err != nil {
		return nil, err
	}
	b.flush()
	if b.total > MaxSize || len(b.book.Chapters) > 5000 {
		return nil, ErrLimit
	}
	if len(b.book.Chapters) == 0 {
		return nil, ErrInvalid
	}
	return &b.book, nil
}

type builder struct {
	book  Book
	body  strings.Builder
	title string
	total int
}

func (b *builder) check(ctx context.Context) error {
	if b.total+b.body.Len() > MaxSize || len(b.book.Chapters) > 5000 || len(b.book.Images) > 5000 {
		return ErrLimit
	}
	return ctx.Err()
}
func (b *builder) flush() {
	if b.body.Len() == 0 {
		return
	}
	title := b.title
	if title == "" {
		title = fmt.Sprintf("第 %d 节", len(b.book.Chapters)+1)
	}
	if len(title) > 512 {
		runes := []rune(title[:512])
		title = string(runes[:min(120, len(runes))])
	}
	data := []byte(`<html xmlns="http://www.w3.org/1999/xhtml"><head><title>` + html.EscapeString(title) + `</title></head><body>` + b.body.String() + "</body></html>")
	b.book.Chapters = append(b.book.Chapters, Resource{Name: fmt.Sprintf("section-%05d.xhtml", len(b.book.Chapters)+1), Title: title, MediaType: "application/xhtml+xml", Data: data})
	b.total += len(data)
	b.body.Reset()
	b.title = ""
}
func (b *builder) paragraph(text string, heading bool) {
	text = strings.TrimSpace(text)
	if text == "" {
		return
	}
	if heading || b.body.Len() > chapterTarget {
		b.flush()
	}
	tag := "p"
	if heading {
		b.title = text
		tag = "h2"
	}
	b.body.WriteString("<" + tag + ">" + html.EscapeString(text) + "</" + tag + ">")
}
func imageName(id string) string { return fmt.Sprintf("image-%x", sha256.Sum256([]byte(id))) }
func (b *builder) illustration(id string) {
	if id != "" {
		b.body.WriteString(`<img src="` + imageName(id) + `" alt="" />`)
	}
}
func (b *builder) image(id string, data []byte, cover bool) error {
	if len(data) > maxImage {
		return ErrLimit
	}
	cfg, typ, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || (typ != "jpeg" && typ != "png" && typ != "gif") {
		return nil
	}
	if cfg.Width < 1 || cfg.Height < 1 || int64(cfg.Width)*int64(cfg.Height) > 16000000 {
		return ErrLimit
	}
	// MOBI 记录可能是完整原件的切片，复制后可释放原件缓冲区。
	if cap(data) > len(data) {
		data = bytes.Clone(data)
	}
	name := imageName(id)
	b.book.Images[name] = Resource{Name: name, MediaType: "image/" + typ, Data: data}
	b.total += len(data)
	if cover {
		b.book.Cover = data
	}
	return nil
}
