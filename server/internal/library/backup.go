package library

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"iread/server/internal/bookfiles"
	"iread/server/internal/store"
)

type BackupSummary struct {
	ID        string    `json:"id"`
	CreatedAt time.Time `json:"createdAt"`
	Books     int       `json:"books"`
	Bytes     int64     `json:"bytes"`
}
type BackupStatus struct {
	Enabled   bool            `json:"enabled"`
	Running   bool            `json:"running"`
	Operation string          `json:"operation"`
	Message   string          `json:"message"`
	Success   bool            `json:"success"`
	Items     []BackupSummary `json:"items"`
	Checked   int             `json:"checked"`
	Total     int             `json:"total"`
	Missing   int             `json:"missing"`
	Damaged   int             `json:"damaged"`
	Orphaned  int             `json:"orphaned"`
}
type BackupManifest struct {
	BackupSummary
	DatabaseSHA256 string             `json:"databaseSHA256"`
	Fonts          map[string]string  `json:"fonts"`
	Originals      []store.BackupBook `json:"originals"`
}
type backupManager struct {
	sync.Mutex
	ctx      context.Context
	dir      string
	dbDir    string
	status   BackupStatus
	finished sync.WaitGroup
}

func (s *Service) EnableBackups(parent context.Context, dir, dbDir string) func() {
	ctx, cancel := context.WithCancel(parent)
	m := &s.backups
	m.ctx, m.dir, m.dbDir = ctx, dir, dbDir
	m.status.Enabled = true
	return func() {
		m.Lock()
		cancel()
		m.Unlock()
		m.finished.Wait()
	}
}

func (s *Service) BackupStatus() (BackupStatus, error) {
	m := &s.backups
	m.Lock()
	status := m.status
	m.Unlock()
	status.Items = []BackupSummary{}
	if !status.Enabled {
		return status, nil
	}
	entries, err := os.ReadDir(m.dir)
	if err != nil {
		return status, err
	}
	for _, entry := range entries {
		if !entry.IsDir() || !validOpaqueID(entry.Name()) {
			continue
		}
		var summary BackupSummary
		if readBackupJSON(m.dir, entry.Name()+"/summary.json", 4096, &summary) != nil || summary.ID != entry.Name() {
			summary = BackupSummary{ID: entry.Name()}
		}
		status.Items = append(status.Items, summary)
	}
	slices.SortFunc(status.Items, func(a, b BackupSummary) int { return b.CreatedAt.Compare(a.CreatedAt) })
	return status, nil
}

func (s *Service) BackupManifest(id string) (BackupManifest, error) {
	m := &s.backups
	var manifest BackupManifest
	if m.dir == "" || !validOpaqueID(id) {
		return manifest, fs.ErrNotExist
	}
	var summary BackupSummary
	if readBackupJSON(m.dir, id+"/summary.json", 4096, &summary) != nil || readBackupJSON(m.dir, id+"/manifest.json", 64<<20, &manifest) != nil || manifest.ID != id || manifest.Books != len(manifest.Originals) || manifest.BackupSummary != summary {
		return manifest, fs.ErrInvalid
	}
	return manifest, nil
}

func (s *Service) RequestBackup(operation, id string) *Error {
	m := &s.backups
	m.Lock()
	defer m.Unlock()
	if m.ctx == nil || m.ctx.Err() != nil || m.status.Running {
		return newError(409, "backup_unavailable", "备份目录未启用或已有任务运行")
	}
	if operation == "create" && id != "" || operation != "create" && (!validOpaqueID(id) || (operation != "verify" && operation != "restore")) {
		return newError(400, "invalid_request", "备份参数无效")
	}
	m.status = BackupStatus{Enabled: true, Running: true, Operation: operation, Message: "准备检查数据库与原件"}
	m.finished.Add(1)
	go func() {
		defer m.finished.Done()
		message, err := s.runBackup(operation, id)
		m.Lock()
		defer m.Unlock()
		m.status.Running = false
		m.status.Success = err == nil
		if err != nil {
			m.status.Message = "任务失败，请核对数据库版本、原件、备份完整性及目录可用空间"
			if m.status.Missing+m.status.Damaged > 0 {
				m.status.Message = fmt.Sprintf("任务失败，缺失 %d 本，损坏或不可读取 %d 本，请核对原件", m.status.Missing, m.status.Damaged)
			}
		} else {
			m.status.Message = message
		}
	}()
	return nil
}

func (s *Service) runBackup(operation, id string) (string, error) {
	m := &s.backups
	ctx := m.ctx
	source := filepath.Join(m.dir, id)
	work := ""
	if operation != "verify" {
		dir, err := os.MkdirTemp(m.dir, ".partial-")
		if err != nil {
			return "", err
		}
		work = dir
		defer os.RemoveAll(dir)
		for _, name := range []string{"books", "db/fonts", "cache"} {
			if err = os.MkdirAll(filepath.Join(work, name), 0700); err != nil {
				return "", err
			}
		}
	}
	var manifest BackupManifest
	var err error
	dbPath := filepath.Join(work, "db", "iread.db")
	booksDir := s.booksDir
	fontsDir := filepath.Join(m.dbDir, "fonts")
	if operation == "create" {
		manifest.ID, err = newID()
		if err != nil {
			return "", err
		}
		manifest.CreatedAt = s.clock()
		if err = s.store.Snapshot(ctx, dbPath); err != nil {
			return "", err
		}
		if err = os.Chmod(dbPath, 0600); err != nil {
			return "", err
		}
		if err = store.InvalidateRestoredSessions(ctx, dbPath); err != nil {
			return "", err
		}
		manifest.Fonts = map[string]string{}
		fonts, readErr := os.ReadDir(fontsDir)
		if readErr != nil && !errors.Is(readErr, fs.ErrNotExist) {
			return "", readErr
		}
		for _, font := range fonts {
			if font.Type().IsRegular() && !strings.HasPrefix(font.Name(), ".") {
				manifest.Fonts[font.Name()] = ""
			}
		}
	} else {
		manifest, err = s.BackupManifest(id)
		if err != nil {
			return "", err
		}
		booksDir = filepath.Join(source, "books")
		fontsDir = filepath.Join(source, "db", "fonts")
	}
	if operation == "verify" {
		dbPath = filepath.Join(source, "db", "iread.db")
	}
	dbSource, dbTarget := source, work
	if operation == "create" {
		dbSource, dbTarget = work, ""
	}
	digest, size, err := transferBackupFile(ctx, dbSource, dbTarget, "db/iread.db")
	if err != nil || operation != "create" && digest != manifest.DatabaseSHA256 {
		return "", fs.ErrInvalid
	}
	manifest.DatabaseSHA256 = digest
	records, err := store.InspectSnapshot(ctx, dbPath)
	if err != nil {
		return "", err
	}
	if operation != "create" && !slices.Equal(records, manifest.Originals) {
		return "", fs.ErrInvalid
	}
	manifest.Originals = records
	manifest.Books = len(records)
	m.Lock()
	m.status.Total = len(records)
	m.status.Message = "校验原件和字体"
	m.Unlock()
	targetBooks, targetFonts := "", ""
	if work != "" {
		targetBooks = filepath.Join(work, "books")
		targetFonts = filepath.Join(work, "db", "fonts")
	}
	for name, expected := range manifest.Fonts {
		if filepath.Base(name) != name {
			return "", fs.ErrInvalid
		}
		actual, n, err := transferBackupFile(ctx, fontsDir, targetFonts, name)
		if err != nil || operation != "create" && actual != expected {
			return "", fs.ErrInvalid
		}
		manifest.Fonts[name] = actual
		size += n
	}
	missing, damaged := 0, 0
	known := make(map[string]bool, len(records))
	for _, book := range records {
		actual, n, err := transferBackupFile(ctx, booksDir, targetBooks, book.Path)
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		if errors.Is(err, fs.ErrNotExist) {
			missing++
		} else if err != nil || actual != book.SHA256 || n != book.Bytes {
			if err != nil && targetBooks != "" {
				return "", err
			}
			damaged++
		}
		known[book.Path] = true
		size += n
		m.Lock()
		m.status.Checked++
		m.status.Missing, m.status.Damaged = missing, damaged
		m.Unlock()
	}
	orphaned := 0
	err = filepath.WalkDir(booksDir, func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() && entry.Name() == stagingDirName {
			return fs.SkipDir
		}
		rel, err := filepath.Rel(booksDir, name)
		if err != nil {
			return err
		}
		if !entry.IsDir() && !known[filepath.ToSlash(rel)] {
			orphaned++
		}
		return ctx.Err()
	})
	if err != nil {
		return "", err
	}
	m.Lock()
	m.status.Orphaned = orphaned
	m.Unlock()
	if missing+damaged > 0 || operation != "create" && (size != manifest.Bytes || orphaned != 0) {
		return "", fs.ErrInvalid
	}
	switch operation {
	case "create":
		manifest.Bytes = size
		for name, value := range map[string]any{"summary.json": manifest.BackupSummary, "manifest.json": manifest} {
			data, err := json.Marshal(value)
			if err != nil {
				return "", err
			}
			if len(data) > 64<<20 {
				return "", fs.ErrInvalid
			}
			if err = os.WriteFile(filepath.Join(work, name), data, 0600); err != nil {
				return "", err
			}
		}
		return "备份已生成", os.Rename(work, filepath.Join(m.dir, manifest.ID))
	case "restore":
		if err := store.InvalidateRestoredSessions(ctx, dbPath); err != nil {
			return "", err
		}
		key, err := newID()
		if err != nil {
			return "", err
		}
		name := "restore-" + key
		return "已恢复至独立目录 " + name, os.Rename(work, filepath.Join(m.dir, name))
	default:
		return "备份校验通过", nil
	}
}

// 只向当前操作的新建空目录复制，路径由库内已登记原件或字体确定。
func transferBackupFile(ctx context.Context, src, dst, name string) (string, int64, error) {
	local, err := bookfiles.LocalPath(name)
	if err != nil {
		return "", 0, err
	}
	in, _, err := bookfiles.Open(src, name)
	if err != nil {
		return "", 0, err
	}
	defer in.Close()
	hash := sha256.New()
	var out io.Writer = hash
	var target *os.File
	if dst != "" {
		file := filepath.Join(dst, local)
		if err = os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			return "", 0, err
		}
		target, err = os.OpenFile(file, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return "", 0, err
		}
		out = io.MultiWriter(hash, target)
	}
	n, err := io.Copy(out, backupReader{ctx, in})
	if target != nil {
		err = errors.Join(err, target.Sync(), target.Close())
	}
	return hex.EncodeToString(hash.Sum(nil)), n, err
}

type backupReader struct {
	ctx    context.Context
	source io.Reader
}

func (r backupReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.source.Read(p)
}

func readBackupJSON(dir, name string, limit int64, target any) error {
	file, info, err := bookfiles.Open(dir, name)
	if err != nil {
		return err
	}
	defer file.Close()
	if info.Size() > limit {
		return fs.ErrInvalid
	}
	decoder := json.NewDecoder(io.LimitReader(file, limit+1))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return err
	}
	if decoder.Decode(new(any)) != io.EOF {
		return fs.ErrInvalid
	}
	return nil
}
