package nativebook

import (
	"bytes"
	"context"
	"io"
	"math/bits"
	"strconv"
)

// KF8 的骨架与正文片段由两份 INDX 表连接。只读取还原正文顺序所需的标签。
// 记录中的偏移均以字节计，重组完成后再解码字符。
type kindleIndex struct {
	offset, size      int
	fragments, insert int
}

func kindleFlow(ctx context.Context, record func(int) []byte, content []byte, skel, frag int) (io.Reader, error) {
	sections, err := readIndex(ctx, record, skel, false)
	if err != nil {
		return nil, err
	}
	fragments, err := readIndex(ctx, record, frag, true)
	if err != nil {
		return nil, err
	}
	var readers []io.Reader
	n, total := 0, 0
	for _, part := range sections {
		if part.offset+part.size > len(content) || part.fragments > len(fragments)-n {
			return nil, ErrInvalid
		}
		skeleton := content[part.offset : part.offset+part.size]
		previous, added := 0, 0
		for _, piece := range fragments[n : n+part.fragments] {
			position := piece.insert - part.offset - added
			start := part.offset + part.size + piece.offset
			if position < previous || position > part.size || start+piece.size > len(content) {
				return nil, ErrInvalid
			}
			if position > previous {
				readers = append(readers, bytes.NewReader(skeleton[previous:position]))
			}
			readers = append(readers, bytes.NewReader(content[start:start+piece.size]))
			previous = position
			added += piece.size
		}
		total += part.size + added
		if total > MaxSize {
			return nil, ErrLimit
		}
		n += part.fragments
		readers = append(readers, bytes.NewReader(skeleton[previous:]))
	}
	if n != len(fragments) || total == 0 {
		return nil, ErrInvalid
	}
	return io.MultiReader(readers...), nil
}

func readIndex(ctx context.Context, record func(int) []byte, index int, fragment bool) ([]kindleIndex, error) {
	header := record(index)
	if len(header) < 28 || string(header[:4]) != "INDX" {
		return nil, ErrInvalid
	}
	offset, count := u32(header, 4), u32(header, 24)
	if offset+12 > len(header) || string(header[offset:offset+4]) != "TAGX" {
		return nil, ErrInvalid
	}
	length, controls := u32(header, offset+4), u32(header, offset+8)
	if count > 128 || length > 268 || controls > 16 {
		return nil, ErrLimit
	}
	if controls < 1 || length < 12 || length%4 != 0 || offset+length > len(header) {
		return nil, ErrInvalid
	}
	tags := header[offset+12 : offset+length]
	var entries []kindleIndex
	for i := 1; i <= count; i++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		data := record(index + i)
		if len(data) < 28 || string(data[:4]) != "INDX" {
			return nil, ErrInvalid
		}
		table, n := u32(data, 20), u32(data, 24)
		if n+len(entries) > 32768 {
			return nil, ErrLimit
		}
		if table+4+2*n > len(data) || string(data[table:table+4]) != "IDXT" {
			return nil, ErrInvalid
		}
		for row := 0; row < n; row++ {
			start := u16(data, table+4+2*row)
			end := table
			if row+1 < n {
				end = u16(data, table+6+2*row)
			}
			if start >= end || end > table {
				return nil, ErrInvalid
			}
			item, err := readIndexItem(data[start:end], tags, controls, fragment)
			if err != nil {
				return nil, err
			}
			entries = append(entries, item)
		}
	}
	return entries, nil
}

type indexField struct{ code, count, span int }

func readIndexItem(data, tags []byte, numControls int, fragment bool) (kindleIndex, error) {
	var item kindleIndex
	k := int(data[0]) + 1
	if k+numControls > len(data) {
		return item, ErrInvalid
	}
	if fragment {
		insert, err := strconv.ParseUint(string(data[1:k]), 10, 32)
		if err != nil {
			return item, ErrInvalid
		}
		item.insert = int(insert)
	}
	controls := data[k : k+numControls]
	rest := data[k+numControls:]
	var fields [64]indexField
	control, n := 0, 0
	for i := 0; i < len(tags); i += 4 {
		if tags[i+3] != 0 {
			control++
			continue
		}
		mask := tags[i+2]
		if mask == 0 || control >= len(controls) {
			return item, ErrInvalid
		}
		val := controls[control] & mask
		if val == 0 {
			continue
		}
		field := indexField{code: int(tags[i])}
		if val == mask && bits.OnesCount8(mask) > 1 {
			span, err := indexInteger(&rest)
			if err != nil {
				return item, err
			}
			field.span = span
		} else {
			field.count = int(val>>bits.TrailingZeros8(mask)) * int(tags[i+1])
		}
		fields[n] = field
		n++
	}
	hasRange := false
	for _, f := range fields[:n] {
		if f.count > 64 || f.span > 256 || f.span > len(rest) {
			return item, ErrInvalid
		}
		stop := len(rest) - f.span
		for j := 0; j < f.count || len(rest) > stop; j++ {
			value, err := indexInteger(&rest)
			if err != nil {
				return item, err
			}
			if f.code == 1 && j == 0 {
				item.fragments = value
			}
			if f.code == 6 {
				if j == 0 {
					item.offset = value
				}
				if j == 1 {
					item.size = value
					hasRange = true
				}
			}
		}
		if f.span > 0 && len(rest) != stop {
			return item, ErrInvalid
		}
	}
	if !hasRange {
		return item, ErrInvalid
	}
	return item, nil
}

// INDX 使用最高位置位表示终止的变长整数。
func indexInteger(data *[]byte) (int, error) {
	value := 0
	for n := 0; n < 5 && len(*data) > 0; n++ {
		current := (*data)[0]
		*data = (*data)[1:]
		value = value*128 + int(current&127)
		if value > MaxSize {
			return 0, ErrLimit
		}
		if current&128 != 0 {
			return value, nil
		}
	}
	return 0, ErrInvalid
}
