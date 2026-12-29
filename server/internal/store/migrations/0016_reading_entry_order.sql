-- 两种书摘共享单调递增的创建序号。历史记录没有时间，按旧顺序回填。
CREATE TABLE reading_entry_order (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  annotation_id INTEGER UNIQUE REFERENCES reading_annotations(id) ON DELETE CASCADE,
  chapter_id INTEGER UNIQUE REFERENCES reading_chapter_favorites(id) ON DELETE CASCADE,
  created_at TEXT,
  CHECK ((annotation_id IS NULL) <> (chapter_id IS NULL))
);
INSERT INTO reading_entry_order(annotation_id,chapter_id)
SELECT annotation_id,chapter_id FROM (
  SELECT id, id AS annotation_id, NULL AS chapter_id, 'selection' AS kind FROM reading_annotations
  UNION ALL
  SELECT id, NULL, id, 'chapter' FROM reading_chapter_favorites
) ORDER BY id, kind;

CREATE TRIGGER order_annotation AFTER INSERT ON reading_annotations
BEGIN
  INSERT INTO reading_entry_order(annotation_id,created_at) VALUES (NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER order_chapter AFTER INSERT ON reading_chapter_favorites
BEGIN
  INSERT INTO reading_entry_order(chapter_id,created_at) VALUES (NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
