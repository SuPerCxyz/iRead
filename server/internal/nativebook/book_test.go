package nativebook

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"strings"
	"testing"
)

func TestFB2BoundsAndSafety(t *testing.T) {
	for _, xml := range []string{
		`<!DOCTYPE FictionBook><FictionBook><body><p>正文</p></body></FictionBook>`,
		`<FictionBook><body></body></FictionBook>`,
		`<FictionBook><body><p>缺少结束标签</p>`,
		"<FictionBook>" + strings.Repeat("<section>", 98),
	} {
		if _, err := Read(t.Context(), strings.NewReader(xml), int64(len(xml)), "fb2"); err == nil {
			t.Fatal("无效 FB2 被接受")
		}
	}
	for _, names := range [][]string{{"../other.fb2"}, {"entry.txt"}, {"first.fb2", "second.fb2"}} {
		var data bytes.Buffer
		z := zip.NewWriter(&data)
		for _, name := range names {
			f, err := z.Create(name)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := f.Write([]byte("<FictionBook><body><section><p>合法</p></section></body></FictionBook>")); err != nil {
				t.Fatal(err)
			}
		}
		if err := z.Close(); err != nil {
			t.Fatal(err)
		}
		if _, err := Read(t.Context(), bytes.NewReader(data.Bytes()), int64(data.Len()), "fb2.zip"); err == nil {
			t.Fatal("非法 ZIP 未被拒绝")
		}
	}
	source := `<FictionBook><body><section><p>&lt;script&gt;只显示文字&lt;/script&gt;</p><image href="https://invalid.example/file.jpg"/></section></body></FictionBook>`
	b, err := Read(t.Context(), strings.NewReader(source), int64(len(source)), "fb2")
	if err != nil {
		t.Fatal(err)
	}
	chapter := string(b.Chapters[0].Data)
	if strings.Contains(chapter, "https://") || strings.Contains(chapter, "<script>") || !strings.Contains(chapter, "只显示文字") {
		t.Fatal("外部链接或脚本未移除")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := Read(ctx, strings.NewReader(source), int64(len(source)), "fb2"); !errors.Is(err, context.Canceled) {
		t.Fatal("取消未生效")
	}
}

func TestPalmDocAndKindleBounds(t *testing.T) {
	decoded, err := palmDoc([]byte{'a', 'b', 'c', 128, 24, 224})
	if err != nil || string(decoded) != "abcabc `" {
		t.Fatalf("解码 %q %v", decoded, err)
	}
	for _, input := range [][]byte{{7, 1}, {128, 0}, {128}, {128, 24}} {
		if _, err := palmDoc(input); !errors.Is(err, ErrInvalid) {
			t.Fatal("不完整记录被接受")
		}
	}
	if _, err := trimMOBIRecord([]byte{0x86}, 2); err == nil {
		t.Fatal("非法尾记录被接受")
	}
	if _, err := readIndexItem([]byte{5}, []byte{1, 1, 3, 0}, 1, false); err == nil {
		t.Fatal("短索引条目未拒绝")
	}
}

func TestHuffmanTableAndRecursiveEntry(t *testing.T) {
	h := make([]byte, 16+1024+256)
	copy(h, "HUFF")
	binary.BigEndian.PutUint32(h[8:], 16)
	binary.BigEndian.PutUint32(h[12:], 16+1024)
	for i := 0; i < 256; i++ {
		binary.BigEndian.PutUint32(h[16+4*i:], 0x181)
	}
	table := make([]byte, 26)
	copy(table, "CDIC")
	binary.BigEndian.PutUint32(table[4:], 16)
	binary.BigEndian.PutUint32(table[8:], 2)
	binary.BigEndian.PutUint32(table[12:], 1)
	binary.BigEndian.PutUint16(table[16:], 4)
	binary.BigEndian.PutUint16(table[18:], 7)
	copy(table[20:], []byte{128, 1, 'B', 128, 1, 'A'})
	record := func(index int) []byte {
		if index == 0 {
			return h
		}
		return table
	}
	dict, err := readHuffman(record, 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	data, err := dict.expand([]byte{0x55}, 0)
	if err != nil || string(data) != "ABABABAB" {
		t.Fatalf("HUFF %q %v", data, err)
	}
	dict.entries[1] = phrase{data: []byte{0}}
	if _, err := dict.expand([]byte{0}, 0); !errors.Is(err, ErrInvalid) {
		t.Fatal("循环引用未拒绝")
	}
}

func TestFB2TextOrder(t *testing.T) {
	source := `<FictionBook><body><section><subtitle>篇名</subtitle><p>图前<image href="#photo"/>图后</p><table><tr><th>项目</th><td>数据</td></tr></table><p>末行</p></section></body></FictionBook>`
	b, err := Read(t.Context(), strings.NewReader(source), int64(len(source)), "fb2")
	if err != nil {
		t.Fatal(err)
	}
	if len(b.Chapters) != 1 || b.Chapters[0].Title != "篇名" {
		t.Fatal("标题或分节不符")
	}
	rest := string(b.Chapters[0].Data)
	for _, term := range []string{"图前", "<img", "图后", "项目", "数据", "末行"} {
		var ok bool
		_, rest, ok = strings.Cut(rest, term)
		if !ok {
			t.Fatalf("正文顺序错误或缺少 %s", term)
		}
	}
}

func TestFB2SingleDirectory(t *testing.T) {
	var data bytes.Buffer
	z := zip.NewWriter(&data)
	f, err := z.Create("book.fb2")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.Write([]byte(`<FictionBook><body><section><p>正文</p></section></body></FictionBook>`)); err != nil {
		t.Fatal(err)
	}
	if err = z.Close(); err != nil {
		t.Fatal(err)
	}
	read := func(src []byte) error {
		_, err := Read(t.Context(), bytes.NewReader(src), int64(len(src)), "fb2.zip")
		return err
	}
	if err := read(data.Bytes()); err != nil {
		t.Fatal(err)
	}
	for _, offset := range []int{4, 8, 10, 12, 16, 20} {
		src := bytes.Clone(data.Bytes())
		binary.LittleEndian.PutUint16(src[len(src)-22+offset:], 0xffff)
		if !errors.Is(read(src), ErrInvalid) {
			t.Fatalf("应拒绝无效目录字段 %d", offset)
		}
	}
}
