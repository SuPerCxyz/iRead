// Package fonts stores account-wide EPUB fonts in the instance data directory.
package fonts

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"
)

const MaxBytes = 32 << 20

var ErrInvalidFont = errors.New("字体名称或内容无效")

type Font struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Format string `json:"format"`
}

type entry struct {
	font Font
	file string
}

type Store struct {
	dir string
	mu  sync.Mutex
}

func New(dir string) *Store {
	if dir == "" {
		return nil
	}
	return &Store{dir: dir}
}

func ValidID(id string) bool {
	return len(id) == sha256.Size*2 && strings.Trim(id, "0123456789abcdef") == ""
}

func validName(name string) bool {
	// 编码后的名称和内容摘要共同作为文件名，长度需适配常见文件系统。
	return name != "" && len(name) <= 120 && utf8.ValidString(name) &&
		!strings.ContainsAny(name, "/\\") && strings.IndexFunc(name, unicode.IsControl) == -1
}

func supported(format string) bool {
	return format == "woff2" || format == "ttf" || format == "otf"
}

func validFont(format string, data []byte) bool {
	if len(data) < 12 || len(data) > MaxBytes {
		return false
	}
	header := string(data[:4])
	if format == "woff2" {
		return header == "wOF2" && len(data) >= 48 &&
			binary.BigEndian.Uint32(data[8:12]) == uint32(len(data)) &&
			binary.BigEndian.Uint16(data[12:14]) > 0 &&
			binary.BigEndian.Uint32(data[16:20]) > 0 &&
			binary.BigEndian.Uint32(data[20:24]) <= uint32(len(data)-48)
	}
	switch header {
	case "OTTO":
		if format != "otf" {
			return false
		}
	case "\x00\x01\x00\x00", "true":
		if format != "ttf" && format != "otf" {
			return false
		}
	default:
		return false
	}
	tables := int(binary.BigEndian.Uint16(data[4:6]))
	end := 12 + tables*16
	if tables == 0 || end > len(data) {
		return false
	}
	for offset := 12; offset < end; offset += 16 {
		start := uint64(binary.BigEndian.Uint32(data[offset+8:]))
		size := uint64(binary.BigEndian.Uint32(data[offset+12:]))
		if (size != 0 && start < uint64(end)) || start+size > uint64(len(data)) {
			return false
		}
	}
	return true
}

func (s *Store) entries() ([]entry, error) {
	info, err := os.Lstat(s.dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, fs.ErrInvalid
	}
	files, err := os.ReadDir(s.dir)
	if err != nil {
		return nil, err
	}
	items := make([]entry, 0, len(files))
	for _, file := range files {
		parts := strings.SplitN(file.Name(), ".", 3)
		if !file.Type().IsRegular() || len(parts) != 3 || !ValidID(parts[0]) || !supported(parts[1]) {
			continue
		}
		name, err := base64.RawURLEncoding.DecodeString(parts[2])
		if err == nil && validName(string(name)) {
			items = append(items, entry{
				font: Font{ID: parts[0], Format: parts[1], Name: string(name)},
				file: filepath.Join(s.dir, file.Name()),
			})
		}
	}
	return items, nil
}

func (s *Store) List() ([]Font, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	entries, err := s.entries()
	if err != nil {
		return nil, err
	}
	fonts := make([]Font, 0, len(entries))
	for _, item := range entries {
		fonts = append(fonts, item.font)
	}
	return fonts, nil
}

func (s *Store) find(id string) (entry, error) {
	if !ValidID(id) {
		return entry{}, fs.ErrNotExist
	}
	items, err := s.entries()
	if err != nil {
		return entry{}, err
	}
	for _, item := range items {
		if item.font.ID == id {
			return item, nil
		}
	}
	return entry{}, fs.ErrNotExist
}

func (s *Store) Put(filename string, data []byte) (Font, error) {
	filename = path.Base(strings.ReplaceAll(filename, "\\", "/"))
	extension := path.Ext(filename)
	format := strings.ToLower(strings.TrimPrefix(extension, "."))
	name := strings.TrimSpace(strings.TrimSuffix(filename, extension))
	if !validName(name) || !supported(format) || !validFont(format, data) {
		return Font{}, ErrInvalidFont
	}
	hash := sha256.Sum256(data)
	font := Font{ID: hex.EncodeToString(hash[:]), Name: name, Format: format}

	s.mu.Lock()
	defer s.mu.Unlock()
	if item, err := s.find(font.ID); err == nil {
		return item.font, nil
	} else if !errors.Is(err, fs.ErrNotExist) {
		return Font{}, err
	}
	if err := os.MkdirAll(s.dir, 0750); err != nil {
		return Font{}, err
	}
	temporary, err := os.CreateTemp(s.dir, ".upload-")
	if err != nil {
		return Font{}, err
	}
	defer os.Remove(temporary.Name())
	defer temporary.Close()
	if _, err := temporary.Write(data); err != nil {
		return Font{}, err
	}
	if err := temporary.Sync(); err != nil {
		return Font{}, err
	}
	if err := temporary.Close(); err != nil {
		return Font{}, err
	}
	encoded := base64.RawURLEncoding.EncodeToString([]byte(font.Name))
	if err := os.Rename(temporary.Name(), filepath.Join(s.dir, font.ID+"."+font.Format+"."+encoded)); err != nil {
		return Font{}, err
	}
	return font, nil
}

func (s *Store) Open(id string) (*os.File, Font, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	item, err := s.find(id)
	if err != nil {
		return nil, Font{}, err
	}
	file, err := os.Open(item.file)
	return file, item.font, err
}

func (s *Store) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	item, err := s.find(id)
	if err != nil {
		return err
	}
	return os.Remove(item.file)
}
