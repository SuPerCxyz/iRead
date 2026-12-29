package epub

import (
	"bytes"
	"context"
	"errors"
	"strconv"
	"sync"
	"time"

	"iread/server/internal/bookfiles"
	"iread/server/internal/nativebook"
)

// 每个构造器仅保留最近一本的解析结果，切书直接替换，空闲一分钟释放。
type nativeCache struct {
	mu         sync.Mutex
	key        string
	book       *nativebook.Book
	timer      *time.Timer
	generation int64
}

// ReleaseNative 供短生命周期的全文索引构造器完成单书读取后立即释放。
func (b *Builder) ReleaseNative() {
	c := &b.native
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.timer != nil {
		c.timer.Stop()
	}
	c.generation++
	c.book = nil
	c.timer = nil
}

func (b *Builder) nativeBook(ctx context.Context, s Source) (*nativebook.Book, error) {
	c := &b.native
	c.mu.Lock()
	defer c.mu.Unlock()
	key := s.StorageRelPath + ":" + s.FileVersion + ":" + strconv.FormatInt(s.IndexVersion, 10)
	if c.key != key || c.book == nil {
		file, info, err := bookfiles.Open(b.booksDir, s.StorageRelPath)
		if err != nil {
			return nil, ErrStorageUnavailable
		}
		defer file.Close()
		book, err := nativebook.Read(ctx, file, info.Size(), nativebook.Format(s.StorageRelPath))
		if errors.Is(err, nativebook.ErrProtected) {
			return nil, ErrContentEncrypted
		}
		if err != nil {
			return nil, normalizeBuildError(ctx, err)
		}
		c.key, c.book = key, book
	}
	if c.timer != nil {
		c.timer.Stop()
	}
	c.generation++
	generation := c.generation
	c.timer = time.AfterFunc(time.Minute, func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.generation == generation {
			c.book = nil
			c.timer = nil
		}
	})
	return c.book, nil
}

func (b *Builder) nativeManifest(ctx context.Context, s Source) (Manifest, error) {
	book, err := b.nativeBook(ctx, s)
	if err != nil {
		return Manifest{}, err
	}
	result := Manifest{SchemaVersion: ManifestSchemaVersion, BookID: s.BookID, FileVersion: s.FileVersion, Format: FormatEPUB, IndexVersion: s.IndexVersion,
		ReadingCapabilities: ReadingCapabilities{CanRead: true, Features: []string{"toc", "bookmarks", "settings", "text-selection"}},
		FormatData: FormatData{
			Rendition:         Rendition{Layout: "reflowable", Flow: "paginated", Spread: "auto", Direction: "ltr"},
			Resources:         map[string]Resource{},
			ContentProtection: ContentProtection{FontObfuscationAlgorithms: []string{}},
		},
	}
	for i, ch := range book.Chapters {
		id := ResourceID(ch.Name)
		result.FormatData.Resources[id] = Resource{Href: ch.Name, MediaType: ch.MediaType, Size: int64(len(ch.Data)), Kind: "chapter"}
		result.FormatData.Spine = append(result.FormatData.Spine, SpineItem{
			Index: i, ResourceID: id, Href: ch.Name, MediaType: ch.MediaType,
			Linear: true, CFIBase: cfiBase(i, "section"+strconv.Itoa(i+1)), Size: int64(len(ch.Data)),
		})
		result.TOC = append(result.TOC, TOCItem{Title: ch.Title, Href: ch.Name, ResourceID: id, Children: []TOCItem{}})
	}
	for _, pic := range book.Images {
		result.FormatData.Resources[ResourceID(pic.Name)] = Resource{Href: pic.Name, MediaType: pic.MediaType, Size: int64(len(pic.Data)), Kind: "image"}
	}
	return result, nil
}
func (b *Builder) nativeResource(ctx context.Context, s Source, name, mediaType string) (*ResourceStream, error) {
	book, err := b.nativeBook(ctx, s)
	if err != nil {
		return nil, err
	}
	data := book.Images[name].Data
	if data == nil {
		for _, ch := range book.Chapters {
			if ch.Name == name {
				data = ch.Data
				break
			}
		}
	}
	if data == nil {
		return nil, ErrResourceNotFound
	}
	return &ResourceStream{ContentType: mediaType, Size: int64(len(data)), reader: bytes.NewReader(data)}, nil
}
