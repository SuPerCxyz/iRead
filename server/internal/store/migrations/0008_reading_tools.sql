-- 阅读区段与文字选区独立于续读指针。旧数据没有可推导的已读区段。
CREATE TABLE reading_annotations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  file_version TEXT NOT NULL,
  anchor_key TEXT NOT NULL,
  locator_type TEXT NOT NULL,
  locator_payload TEXT NOT NULL,
  rects TEXT NOT NULL,
  quote TEXT NOT NULL,
  highlighted INTEGER NOT NULL CHECK (highlighted IN (0, 1)),
  saved INTEGER NOT NULL CHECK (saved IN (0, 1)),
  UNIQUE (book_id, file_version, anchor_key)
);
CREATE INDEX idx_reading_annotations_book_id ON reading_annotations (book_id, id DESC);
CREATE INDEX idx_reading_annotations_saved_id ON reading_annotations (id DESC) WHERE saved = 1;

CREATE TABLE reading_coverage (
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  file_version TEXT NOT NULL,
  total INTEGER NOT NULL CHECK (total BETWEEN 1 AND 1000000),
  ranges_json TEXT NOT NULL,
  sections_json TEXT NOT NULL,
  PRIMARY KEY (book_id, file_version)
);
