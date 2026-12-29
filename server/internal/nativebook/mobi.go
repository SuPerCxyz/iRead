package nativebook

import (
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"strconv"
	"strings"
	"unicode/utf8"

	"golang.org/x/net/html"
	"golang.org/x/net/html/charset"
)

func u16(data []byte, offset int) int { return int(binary.BigEndian.Uint16(data[offset:])) }
func u32(data []byte, offset int) int { return int(binary.BigEndian.Uint32(data[offset:])) }

// Palm 数据库记录按大端偏移排列。只解释未加密的正文记录。
func (b *builder) readMOBI(ctx context.Context, r io.ReaderAt, size int64, kf8 bool) error {
	data := make([]byte, int(size))
	_, err := r.ReadAt(data, 0)
	if err != nil || len(data) < 86 || string(data[60:68]) != "BOOKMOBI" {
		return ErrInvalid
	}
	count := u16(data, 76)
	if count < 2 || 78+8*count > len(data) {
		return ErrInvalid
	}
	offsets := make([]int, count+1)
	offsets[count] = len(data)
	for i := count - 1; i >= 0; i-- {
		off := u32(data, 78+i*8)
		if off < 78+8*count || off > offsets[i+1] {
			return ErrInvalid
		}
		offsets[i] = off
	}
	record := func(i int) []byte {
		if i < 0 || i >= count {
			return nil
		}
		return data[offsets[i]:offsets[i+1]]
	}
	h := record(0)
	if len(h) < 116 || string(h[16:20]) != "MOBI" {
		return ErrInvalid
	}
	header := u32(h, 20) + 16
	if header < 116 || header > len(h) {
		return ErrInvalid
	}
	if u16(h, 12) != 0 || (header >= 180 && u32(h, 172) != 0 && u32(h, 172) != 0xffffffff) {
		return ErrProtected
	}
	version := u32(h, 36)
	if version < 1 || version > 8 || kf8 && version != 8 {
		return ErrInvalid
	}
	declared, n := u32(h, 4), u16(h, 8)
	if n == 0 || n >= count || declared == 0 {
		return ErrInvalid
	}
	if declared > MaxSize {
		return ErrLimit
	}
	enc := u32(h, 28)
	if enc != 65001 && enc != 1252 {
		return ErrInvalid
	}
	start, length := u32(h, 84), u32(h, 88)
	if length > 0 && length <= 2048 && start+length <= len(h) {
		b.book.Title = mobiString(h[start:start+length], enc)
	}
	firstImage := u32(h, 108)
	if header >= 132 && u32(h, 128)&64 != 0 {
		if err := b.mobiMetadata(h[header:], enc, firstImage, record); err != nil {
			return err
		}
	}
	flags := 0
	if header >= 244 {
		flags = u16(h, 242)
	}
	compression := u16(h, 0)
	var dictionary *huffman
	if compression == 17480 {
		if header < 120 {
			return ErrInvalid
		}
		dictionary, err = readHuffman(record, u32(h, 112), u32(h, 116))
		if err != nil {
			return err
		}
	}
	var text bytes.Buffer
	text.Grow(declared)
	for i := 1; i <= n; i++ {
		if err := ctx.Err(); err != nil {
			return err
		}
		block, err := trimMOBIRecord(record(i), flags)
		if err != nil {
			return err
		}
		switch compression {
		case 1:
		case 2:
			block, err = palmDoc(block)
		case 17480:
			block, err = dictionary.expand(block, 0)
		default:
			return ErrInvalid
		}
		if err != nil {
			return err
		}
		if text.Len()+len(block) > MaxSize {
			return ErrLimit
		}
		text.Write(block)
	}
	if text.Len() < declared {
		return ErrInvalid
	}
	content := text.Bytes()[:declared]
	// KF8 的第一条 FDST 流是正文，后续样式与脚本不作为可见文字。
	if version == 8 && header >= 200 {
		fdst := record(u32(h, 192))
		if len(fdst) >= 20 && string(fdst[:4]) == "FDST" {
			end := u32(fdst, 16)
			if end < 1 || end > len(content) {
				return ErrInvalid
			}
			content = content[:end]
		}
	}
	var reader io.Reader = bytes.NewReader(content)
	if version == 8 && header >= 256 {
		skel, frag := u32(h, 252), u32(h, 248)
		if skel != 0 && skel != 0xffffffff && frag != 0 && frag != 0xffffffff {
			reader, err = kindleFlow(ctx, record, content, skel, frag)
			if err != nil {
				return err
			}
		}
	}
	if enc == 1252 {
		reader, err = charset.NewReaderLabel("windows-1252", reader)
		if err != nil {
			return err
		}
	} else if !utf8.Valid(content) {
		return ErrInvalid
	}
	return b.readHTML(ctx, reader, func(index int) []byte { return record(firstImage + index - 1) })
}

func trimMOBIRecord(data []byte, flags int) ([]byte, error) {
	for mask := flags >> 1; mask != 0; mask >>= 1 {
		if mask&1 == 0 {
			continue
		}
		size := 0
		for _, x := range data[max(0, len(data)-4):] {
			if x&128 != 0 {
				size = 0
			}
			size = size<<7 | int(x&127)
		}
		if size <= 0 || size > len(data) {
			return nil, ErrInvalid
		}
		data = data[:len(data)-size]
	}
	if flags&1 != 0 {
		if len(data) == 0 {
			return nil, ErrInvalid
		}
		size := int(data[len(data)-1]&3) + 1
		if size > len(data) {
			return nil, ErrInvalid
		}
		data = data[:len(data)-size]
	}
	return data, nil
}

func palmDoc(block []byte) ([]byte, error) {
	out := make([]byte, 0, 4096)
	for i := 0; i < len(block); i++ {
		x := block[i]
		switch {
		case x >= 1 && x <= 8:
			if i+int(x) >= len(block) {
				return nil, ErrInvalid
			}
			out = append(out, block[i+1:i+1+int(x)]...)
			i += int(x)
		case x < 128:
			out = append(out, x)
		case x < 192:
			if i+1 == len(block) {
				return nil, ErrInvalid
			}
			pair := u16(block, i)
			i++
			distance := pair >> 3 & 2047
			if distance < 1 || distance > len(out) {
				return nil, ErrInvalid
			}
			for j := 0; j < (pair&7)+3; j++ {
				out = append(out, out[len(out)-distance])
			}
		default:
			out = append(out, ' ', x^128)
		}
		if len(out) > 65536 {
			return nil, ErrLimit
		}
	}
	return out, nil
}

// 仅保留可见文字、段落、标题和本地图片，不把来源 HTML、脚本或 URL 交给浏览器。
func (b *builder) readHTML(ctx context.Context, input io.Reader, image func(int) []byte) error {
	z := html.NewTokenizer(input)
	z.SetMaxBuf(4 << 20)
	var text strings.Builder
	skip, heading := "", false
	// 无效图片也只探测一次，避免反复解析相同的损坏记录。
	var checked [65536]bool
	flush := func() { b.paragraph(text.String(), heading); text.Reset() }
	for {
		if err := b.check(ctx); err != nil {
			return err
		}
		kind := z.Next()
		if kind == html.ErrorToken {
			if z.Err() != io.EOF {
				return ErrInvalid
			}
			flush()
			return nil
		}
		t := z.Token()
		if skip != "" {
			if kind == html.EndTagToken && t.Data == skip {
				skip = ""
			}
			continue
		}
		if kind == html.TextToken {
			text.WriteString(strings.ReplaceAll(t.Data, "\x00", ""))
			if text.Len() > chapterTarget {
				flush()
			}
			continue
		}
		if kind != html.StartTagToken && kind != html.EndTagToken && kind != html.SelfClosingTagToken {
			continue
		}
		switch t.Data {
		case "head", "style", "script", "noscript", "svg":
			if kind == html.StartTagToken {
				skip = t.Data
			}
		case "h1", "h2", "h3", "h4", "h5", "h6":
			flush()
			heading = kind == html.StartTagToken
		case "p", "div", "li", "br", "tr", "body", "blockquote", "section":
			flush()
		case "mbp:pagebreak":
			flush()
			b.flush()
		case "img":
			for _, a := range t.Attr {
				idx := 0
				if a.Key == "recindex" {
					idx, _ = strconv.Atoi(a.Val)
				}
				if a.Key == "src" && strings.HasPrefix(a.Val, "kindle:embed:") {
					id, _, _ := strings.Cut(strings.TrimPrefix(a.Val, "kindle:embed:"), "?")
					n, _ := strconv.ParseInt(id, 32, 32)
					idx = int(n)
				}
				if idx < 1 || idx > 65535 {
					continue
				}
				name := strconv.Itoa(idx)
				if _, ok := b.book.Images[imageName(name)]; !ok && !checked[idx] {
					checked[idx] = true
					data := image(idx)
					if err := b.image(name, data, len(b.book.Cover) == 0); err != nil {
						return err
					}
				}
				if _, ok := b.book.Images[imageName(name)]; ok {
					flush()
					b.illustration(name)
					break
				}
			}
		}
	}
}

func mobiString(data []byte, enc int) string {
	if len(data) > 2048 {
		return ""
	}
	if enc == 1252 {
		r, err := charset.NewReaderLabel("windows-1252", bytes.NewReader(data))
		if err != nil {
			return ""
		}
		data, err = io.ReadAll(r)
		if err != nil {
			return ""
		}
	}
	if !utf8.Valid(data) || bytes.ContainsRune(data, 0) {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func (b *builder) mobiMetadata(exth []byte, enc, firstImage int, record func(int) []byte) error {
	if len(exth) < 12 || string(exth[:4]) != "EXTH" {
		return ErrInvalid
	}
	end, n := u32(exth, 4), u32(exth, 8)
	if end < 12 || end > len(exth) || n > 4096 {
		return ErrInvalid
	}
	pos := 12
	for i := 0; i < n; i++ {
		if pos+8 > end {
			return ErrInvalid
		}
		tag, size := u32(exth, pos), u32(exth, pos+4)
		if size < 8 || pos+size > end {
			return ErrInvalid
		}
		field := exth[pos+8 : pos+size]
		switch tag {
		case 100:
			if author := mobiString(field, enc); author != "" && len(b.book.Authors) < 100 {
				b.book.Authors = append(b.book.Authors, author)
			}
		case 201:
			if len(field) == 4 && len(b.book.Cover) == 0 {
				index := u32(field, 0)
				if index < 65535 {
					if err := b.image(strconv.Itoa(index+1), record(firstImage+index), true); err != nil {
						return err
					}
				}
			}
		case 503:
			if title := mobiString(field, enc); title != "" {
				b.book.Title = title
			}
		}
		pos += size
	}
	return nil
}
