package library

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io/fs"
	"iread/server/internal/store"
	"os"
	"path"
	"sync"
	"time"

	"iread/server/internal/bookfiles"
)

type ImportFailure struct {
	File   string `json:"file"`
	Reason string `json:"reason"`
}

type ImportStatus struct {
	Enabled    bool            `json:"enabled"`
	Running    bool            `json:"running"`
	Scanned    int             `json:"scanned"`
	Imported   int             `json:"imported"`
	Unchanged  int             `json:"unchanged"`
	Duplicates int             `json:"duplicates"`
	Failed     int             `json:"failed"`
	Errors     []ImportFailure `json:"errors"`
	FinishedAt *time.Time      `json:"finishedAt,omitempty"`
}

type importScanner struct {
	sync.Mutex
	status  ImportStatus
	request chan struct{}
}

// StartImports 在注册请求处理前启动一次，退出时等候正在写入的导入任务清理完毕。
func (s *Service) StartImports(parent context.Context, dir string) func() {
	ctx, cancel := context.WithCancel(parent)
	done := make(chan struct{})
	scanner := &s.imports
	scanner.request = make(chan struct{}, 1)
	scanner.status.Enabled = true
	s.RequestImport()
	go func() {
		defer close(done)
		tick := time.NewTicker(30 * time.Minute)
		defer tick.Stop()

		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				s.RequestImport()
			case <-scanner.request:
				s.scanImports(ctx, dir)
			}
		}
	}()
	return func() { cancel(); <-done }
}
func (s *Service) ImportStatus() ImportStatus {
	scanner := &s.imports
	scanner.Lock()
	defer scanner.Unlock()
	status := scanner.status
	status.Errors = append([]ImportFailure{}, status.Errors...)
	return status
}
func (s *Service) RequestImport() bool {
	scanner := &s.imports
	scanner.Lock()
	defer scanner.Unlock()
	if !scanner.status.Enabled || scanner.status.Running {
		return false
	}
	scanner.status = ImportStatus{Enabled: true, Running: true}
	scanner.request <- struct{}{}
	return true
}

func (s *Service) scanImports(ctx context.Context, dir string) {
	next := make(map[string]store.ImportRecord)
	scanner := &s.imports
	defer func() {
		now := s.clock()
		scanner.Lock()
		scanner.status.Running = false
		scanner.status.FinishedAt = &now
		scanner.Unlock()
	}()
	fail := func(name, reason string) {
		scanner.Lock()
		defer scanner.Unlock()
		scanner.status.Failed++
		if len(scanner.status.Errors) < 50 {
			scanner.status.Errors = append(scanner.status.Errors, ImportFailure{path.Base(name), reason})
		}
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		fail(".", "无法读取导入目录")
		return
	}
	defer root.Close()
	previous, err := s.store.ImportIndex(ctx)
	if err != nil {
		fail(".", "无法读取上次扫描记录")
		return
	}
	err = fs.WalkDir(root.FS(), ".", func(name string, entry fs.DirEntry, err error) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			fail(name, "无法读取目录条目")
			return nil
		}
		if entry.IsDir() || !entry.Type().IsRegular() || !allowedExtension(fileExtension(entry.Name())) {
			return nil
		}
		scanner.Lock()
		scanner.status.Scanned++
		scanner.Unlock()
		file, info, err := bookfiles.Open(dir, name)
		if err != nil {
			fail(name, "无法读取原件")
			return nil
		}
		defer file.Close()
		key := fmt.Sprintf("%x", sha256.Sum256([]byte(dir+"\x00"+name)))
		identity := importFileIdentity(info)
		fingerprint := fmt.Sprintf("%x", sha256.Sum256([]byte(identity)))
		if old, ok := previous[key]; ok && identity != "" && old.Identity == fingerprint {
			next[key] = old
			scanner.Lock()
			scanner.status.Unchanged++
			scanner.status.Duplicates++
			scanner.Unlock()
			return nil
		}
		id, err := newID()
		if err != nil {
			fail(name, "无法创建导入任务")
			return nil
		}
		intent, _, apiErr := s.CreateUploadIntent(ctx, "import-"+id, entry.Name(), info.Size())
		if apiErr != nil {
			fail(name, apiErr.Message)
			return nil
		}
		result, apiErr := s.UploadContent(ctx, UploadContentInput{UploadID: intent.ID, ContentLength: info.Size(), Body: file, ContentType: "application/octet-stream"})
		if apiErr != nil {
			fail(name, apiErr.Message)
			return nil
		}
		bookID := result.BookID
		if result.State == StateDuplicate {
			bookID = result.DuplicateOfBookID
		}
		if current, err := file.Stat(); err == nil && bookID != nil && identity != "" && identity == importFileIdentity(current) {
			next[key] = store.ImportRecord{Identity: fingerprint, BookID: *bookID}
		}
		scanner.Lock()
		if result.State == StateDuplicate {
			scanner.status.Duplicates++
		} else {
			scanner.status.Imported++
		}
		scanner.Unlock()
		return nil
	})
	if err != nil && ctx.Err() == nil {
		fail(".", "扫描中断")
	}
	if err == nil && ctx.Err() == nil {
		if e := s.store.UpdateImportIndex(ctx, previous, next); e != nil {
			fail(".", "无法保存增量扫描记录")
		}
	}
}
