DROP VIEW active_books;
-- 扩展书库实际原件格式。此迁移由专用连接执行，事务提交前检查全部外键。
CREATE TABLE books_expanded (
  id TEXT PRIMARY KEY CHECK (length(id) = 32 AND id NOT GLOB '*[^0-9A-Fa-f]*'),
  display_title TEXT NOT NULL CHECK (length(display_title) BETWEEN 1 AND 500),
  format TEXT NOT NULL CHECK (format IN ('epub', 'pdf', 'cbz', 'cbr', 'md', 'txt', 'docx', 'doc', 'rtf', 'odt', 'mobi', 'azw3', 'fb2', 'fb2.zip')),
  status TEXT NOT NULL CHECK (status IN ('indexing', 'ready', 'unsupported', 'error')),
  index_version INTEGER NOT NULL DEFAULT 0 CHECK (index_version >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  display_title_user_set INTEGER NOT NULL DEFAULT 0 CHECK (display_title_user_set IN (0, 1))
);

INSERT INTO books_expanded (
  id, display_title, format, status, index_version, created_at, updated_at, display_title_user_set
)
SELECT id, display_title, format, status, index_version, created_at, updated_at, display_title_user_set
FROM books;

-- 重建短暂移除 books，避免 ALTER TABLE 校验依赖它的跨表触发器失败。
DROP TRIGGER keep_reading_annotation_note_before_delete;
DROP TABLE books;
ALTER TABLE books_expanded RENAME TO books;

CREATE TRIGGER keep_reading_annotation_note_before_delete
BEFORE DELETE ON reading_annotations
WHEN OLD.note <> '' AND EXISTS (SELECT 1 FROM books WHERE id = OLD.book_id)
BEGIN
  UPDATE reading_annotations SET highlighted = 0, saved = 0 WHERE id = OLD.id;
  SELECT RAISE(IGNORE);
END;

CREATE INDEX idx_books_created_id ON books (created_at DESC, id DESC);
CREATE INDEX idx_books_updated_id ON books (updated_at DESC, id DESC);
CREATE INDEX idx_books_title_nocase_id ON books (display_title COLLATE NOCASE, id);
CREATE INDEX idx_books_format_created_id ON books (format, created_at DESC, id);
CREATE INDEX idx_books_status_created_id ON books (status, created_at DESC, id);

CREATE TABLE book_files_expanded (
  book_id TEXT PRIMARY KEY NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  original_file_name TEXT NOT NULL
    CHECK (length(original_file_name) BETWEEN 1 AND 512 AND instr(original_file_name, char(0)) = 0),
  extension TEXT NOT NULL CHECK (extension IN (
    'epub', 'pdf', 'cbz', 'cbr', 'md', 'markdown', 'txt', 'docx', 'doc', 'rtf', 'odt', 'mobi', 'azw3', 'fb2', 'fb2.zip'
  )),
  media_type TEXT NOT NULL,
  sha256 TEXT NOT NULL UNIQUE CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  storage_rel_path TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

INSERT INTO book_files_expanded (
  book_id, original_file_name, extension, media_type, sha256, byte_size, storage_rel_path, created_at
)
SELECT book_id, original_file_name, extension, media_type, sha256, byte_size, storage_rel_path, created_at
FROM book_files;

DROP TABLE book_files;
ALTER TABLE book_files_expanded RENAME TO book_files;
CREATE VIEW active_books AS
  SELECT b.* FROM books b WHERE NOT EXISTS(SELECT 1 FROM book_trash t WHERE t.book_id=b.id);
