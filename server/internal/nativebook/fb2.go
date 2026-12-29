package nativebook

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/xml"
	"io"
	"io/fs"
	"strings"

	"golang.org/x/net/html/charset"
)

func (b *builder) readFB2(ctx context.Context, r io.ReaderAt, size int64, zipped bool) error {
	var input io.Reader = io.NewSectionReader(r, 0, size)
	if zipped {
		// 单书包无需 ZIP64。先限制中央目录，避免解析海量伪造条目后再拒绝。
		tail := make([]byte, min(size, 65557))
		if _, err := r.ReadAt(tail, size-int64(len(tail))); err != nil {
			return ErrInvalid
		}
		end := bytes.LastIndex(tail, []byte("PK\x05\x06"))
		if end < 0 || len(tail)-end < 22 {
			return ErrInvalid
		}
		footer := tail[end:]
		le := binary.LittleEndian
		directorySize := int64(le.Uint32(footer[12:]))
		directoryOffset := int64(le.Uint32(footer[16:]))
		if le.Uint32(footer[4:]) != 0 || le.Uint16(footer[8:]) != 1 || le.Uint16(footer[10:]) != 1 ||
			directorySize < 46 || directorySize >= 65535 || directoryOffset+directorySize != size-int64(len(footer)) ||
			int(le.Uint16(footer[20:])) != len(footer)-22 {
			return ErrInvalid
		}
		z, err := zip.NewReader(r, size)
		if err != nil || len(z.File) != 1 {
			return ErrInvalid
		}
		entry := z.File[0]
		if entry.Flags&1 != 0 {
			return ErrProtected
		}
		if !fs.ValidPath(entry.Name) || strings.ContainsAny(entry.Name, "\\:") || !entry.Mode().IsRegular() || Format(entry.Name) != "fb2" {
			return ErrInvalid
		}
		if entry.UncompressedSize64 > MaxSize || entry.UncompressedSize64 > 200*entry.CompressedSize64 {
			return ErrLimit
		}
		file, err := entry.Open()
		if err != nil {
			return ErrInvalid
		}
		defer file.Close()
		input = io.LimitReader(file, MaxSize+1)
	}
	d := xml.NewDecoder(input)
	d.CharsetReader = charset.NewReaderLabel
	var text, author strings.Builder
	var root bool
	var depth, body, section, title, block, binary, metadata, insideAuthor, cover int
	var imageID, coverID string
	for {
		if err := b.check(ctx); err != nil {
			return err
		}
		token, err := d.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return ErrInvalid
		}
		switch t := token.(type) {
		case xml.Directive:
			return ErrInvalid
		case xml.StartElement:
			depth++
			if depth > 96 {
				return ErrLimit
			}
			name := t.Name.Local
			if depth == 1 {
				if root || name != "FictionBook" {
					return ErrInvalid
				}
				root = true
			}
			switch name {
			case "title-info":
				metadata = depth
			case "author":
				if metadata != 0 {
					author.Reset()
					insideAuthor = depth
				}
			case "coverpage":
				cover = depth
			case "body":
				body = depth
			case "section":
				if body != 0 {
					section++
					if section == 1 {
						b.flush()
					}
				}
			case "title":
				if body != 0 {
					title = depth
				}
			case "subtitle", "p", "v", "td", "th", "text-author", "date":
				text.Reset()
				block = depth
				if name == "subtitle" && body != 0 {
					title = depth
				}
			case "image":
				for _, a := range t.Attr {
					if a.Name.Local != "href" || !strings.HasPrefix(a.Value, "#") {
						continue
					}
					id := strings.TrimPrefix(a.Value, "#")
					if cover != 0 {
						coverID = id
					} else if body != 0 {
						if block != 0 {
							b.paragraph(text.String(), title != 0)
							text.Reset()
						}
						b.illustration(id)
					}
				}
			case "binary":
				binary = depth
				imageID = ""
				text.Reset()
				for _, a := range t.Attr {
					if a.Name.Local == "id" {
						imageID = a.Value
					}
				}
			case "book-title", "first-name", "middle-name", "last-name", "nickname":
				text.Reset()
			}
		case xml.CharData:
			if binary != 0 || body != 0 || metadata != 0 {
				if text.Len()+len(t) > 12<<20 {
					return ErrLimit
				}
				text.Write(t)
			}
		case xml.EndElement:
			name := t.Name.Local
			switch name {
			case "book-title":
				if metadata != 0 && text.Len() <= 2048 {
					b.book.Title = strings.TrimSpace(text.String())
				}
			case "first-name", "middle-name", "last-name", "nickname":
				if insideAuthor != 0 && author.Len()+text.Len() < 1024 {
					author.WriteString(strings.TrimSpace(text.String()) + " ")
				}
			case "author":
				if depth == insideAuthor {
					if a := strings.TrimSpace(author.String()); a != "" && len(b.book.Authors) < 100 {
						b.book.Authors = append(b.book.Authors, a)
					}
					insideAuthor = 0
				}
			case "section":
				if section > 0 {
					section--
				}
			case "p", "v", "subtitle", "td", "th", "text-author", "date":
				if depth == block {
					block = 0
				}
				if body != 0 {
					b.paragraph(text.String(), title != 0)
					text.Reset()
				}
			case "binary":
				if imageID != "" {
					data, err := base64.StdEncoding.DecodeString(strings.Map(func(r rune) rune {
						if r == ' ' || r == '\t' {
							return -1
						}
						return r
					}, text.String()))
					if err != nil {
						return ErrInvalid
					}
					if err := b.image(imageID, data, imageID == coverID); err != nil {
						return err
					}
				}
				binary = 0
				text.Reset()
			}
			if depth == title {
				title = 0
			}
			if depth == body {
				body = 0
				section = 0
				b.flush()
			}
			if depth == metadata {
				metadata = 0
			}
			if depth == cover {
				cover = 0
			}
			depth--
		}
	}
	if !root || depth != 0 {
		return ErrInvalid
	}
	return nil
}
