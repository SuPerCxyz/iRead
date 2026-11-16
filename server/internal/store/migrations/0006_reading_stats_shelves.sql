-- 阶段9：阅读统计会话、书架（智能范围/收藏/系列）、年度目标与自定义智能范围。
-- 仅保存升级后由前端上报的阅读会话；不回溯历史，不伪造阅读时长。

CREATE TABLE reading_sessions (
  session_id TEXT PRIMARY KEY NOT NULL
    CHECK (length(session_id) = 32 AND session_id NOT GLOB '*[^0-9A-Fa-f]*'),
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  profile TEXT NOT NULL CHECK (profile IN ('web', 'mobile')),
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  duration_seconds INTEGER NOT NULL
    CHECK (duration_seconds >= 0 AND duration_seconds <= 1800),
  pages_delta INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_reading_sessions_started
  ON reading_sessions (started_at);
CREATE INDEX idx_reading_sessions_book_started
  ON reading_sessions (book_id, started_at DESC);

CREATE TABLE collections (
  collection_id TEXT PRIMARY KEY NOT NULL
    CHECK (length(collection_id) = 32 AND collection_id NOT GLOB '*[^0-9A-Fa-f]*'),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  description TEXT NULL,
  icon TEXT NULL,
  color TEXT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_collections_sort_order
  ON collections (sort_order, created_at, collection_id);

CREATE TABLE collection_books (
  collection_id TEXT NOT NULL REFERENCES collections(collection_id) ON DELETE CASCADE,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  added_at TEXT NOT NULL,
  PRIMARY KEY (collection_id, book_id)
);

CREATE INDEX idx_collection_books_book
  ON collection_books (book_id, collection_id);

CREATE TABLE smart_scopes (
  scope_id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  rule_json TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE reading_goals (
  year INTEGER PRIMARY KEY NOT NULL CHECK (year BETWEEN 1970 AND 9999),
  target_books INTEGER NOT NULL CHECK (target_books >= 0 AND target_books <= 100000),
  updated_at TEXT NOT NULL
);

-- 系列聚合所需的元数据列；使用 ADD COLUMN 保持既有书籍与索引数据。
ALTER TABLE book_metadata ADD COLUMN series TEXT NULL;
ALTER TABLE book_metadata ADD COLUMN series_index REAL NULL
  CHECK (series_index IS NULL OR series_index >= 0.0);

CREATE INDEX idx_book_metadata_series
  ON book_metadata (series, book_id);
