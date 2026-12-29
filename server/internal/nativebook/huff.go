package nativebook

// HUFF/CDIC 的短码表与长码区间。递归词条只展开一次并限制深度、字典及正文大小。
type phrase struct {
	data            []byte
	literal, active bool
}
type huffman struct {
	short      [256]int
	low, high  [33]int
	entries    []phrase
	size       int
	operations int
}

func readHuffman(record func(int) []byte, start, count int) (*huffman, error) {
	if count < 2 || count > 512 {
		return nil, ErrLimit
	}
	table := record(start)
	if len(table) < 16 || string(table[:4]) != "HUFF" {
		return nil, ErrInvalid
	}
	a, b := u32(table, 8), u32(table, 12)
	if a+1024 > len(table) || b+256 > len(table) {
		return nil, ErrInvalid
	}
	d := new(huffman)
	for i := range d.short {
		d.short[i] = u32(table, a+i*4)
	}
	for i := 0; i < 32; i++ {
		d.low[i+1] = u32(table, b+i*8)
		d.high[i+1] = u32(table, b+i*8+4)
	}
	for i := 1; i < count; i++ {
		rec := record(start + i)
		if len(rec) < 16 || string(rec[:4]) != "CDIC" {
			return nil, ErrInvalid
		}
		base, total, bits := u32(rec, 4), u32(rec, 8), u32(rec, 12)
		if total > 262144 || bits > 16 || base > len(rec) {
			return nil, ErrLimit
		}
		n := min(1<<bits, total-len(d.entries))
		if n < 1 || base+n*2 > len(rec) {
			return nil, ErrInvalid
		}
		for j := 0; j < n; j++ {
			off := base + u16(rec, base+j*2)
			if off+2 > len(rec) {
				return nil, ErrInvalid
			}
			word := u16(rec, off)
			end := off + 2 + (word & 32767)
			if end > len(rec) {
				return nil, ErrInvalid
			}
			d.entries = append(d.entries, phrase{data: rec[off+2 : end], literal: word&32768 != 0})
		}
	}
	return d, nil
}

func (d *huffman) expand(input []byte, depth int) ([]byte, error) {
	if depth > 32 {
		return nil, ErrLimit
	}
	out := make([]byte, 0)
	for pos := 0; pos < len(input)*8; {
		d.operations++
		if d.operations > MaxSize {
			return nil, ErrLimit
		}
		var window uint64
		for i := pos / 8; i < pos/8+5; i++ {
			window <<= 8
			if i < len(input) {
				window |= uint64(input[i])
			}
		}
		bits := int(uint32(window >> (8 - pos%8)))
		value := d.short[bits>>24]
		length, top := value&31, value>>8
		if length < 1 {
			return nil, ErrInvalid
		}
		if value&128 == 0 {
			for length <= 32 && bits>>(32-length) < d.low[length] {
				length++
			}
			if length > 32 {
				return nil, ErrInvalid
			}
			top = d.high[length]
		}
		pos += length
		if pos > len(input)*8 {
			break
		}
		index := top - (bits >> (32 - length))
		if index < 0 || index >= len(d.entries) {
			return nil, ErrInvalid
		}
		p := &d.entries[index]
		if p.active {
			return nil, ErrInvalid
		}
		if !p.literal {
			p.active = true
			data, err := d.expand(p.data, depth+1)
			if err != nil {
				return nil, err
			}
			d.size += len(data)
			if d.size > 16<<20 {
				return nil, ErrLimit
			}
			p.data, p.literal, p.active = data, true, false
		}
		if len(out)+len(p.data) > 65536 {
			return nil, ErrLimit
		}
		out = append(out, p.data...)
	}
	return out, nil
}
