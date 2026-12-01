ALTER TABLE reading_annotations ADD COLUMN note TEXT NOT NULL DEFAULT '';
ALTER TABLE reading_annotations ADD COLUMN section_titles TEXT NOT NULL DEFAULT '[]';

CREATE TABLE reading_chapter_favorites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  file_version TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('epub-toc', 'pdf-outline')),
  node_path TEXT NOT NULL,
  titles TEXT NOT NULL,
  locator TEXT NOT NULL,
  saved INTEGER NOT NULL CHECK (saved IN (0, 1)),
  note TEXT NOT NULL DEFAULT '',
  UNIQUE (book_id, file_version, source, node_path)
);
CREATE INDEX idx_reading_chapter_favorites_book_id ON reading_chapter_favorites (book_id, id DESC);

-- 旧服务会在划线与收藏均关闭时删行。正常撤销仍成功，只保留该选段的笔记。
CREATE TRIGGER keep_reading_annotation_note_before_delete
BEFORE DELETE ON reading_annotations
WHEN OLD.note <> '' AND EXISTS (SELECT 1 FROM books WHERE id = OLD.book_id)
BEGIN
  UPDATE reading_annotations SET highlighted = 0, saved = 0 WHERE id = OLD.id;
  SELECT RAISE(IGNORE);
END;
