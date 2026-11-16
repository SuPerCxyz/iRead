-- 在线元数据抓取（阶段10）：补充 book_metadata 的来源字段，新增外部 provider
-- 配置、字段来源优先级与 provider 结果缓存。series/series_index 已由
-- 0006_reading_stats_shelves.sql 添加，本迁移不重复声明。

ALTER TABLE book_metadata ADD COLUMN metadata_source TEXT NULL;
ALTER TABLE book_metadata ADD COLUMN cover_source TEXT NULL;
ALTER TABLE book_metadata ADD COLUMN metadata_fetched_at TEXT NULL;

-- 记录用户是否显式改过显示书名。在线元数据只允许在未改名且标题仍为
-- 文件名 fallback 时补写 books.display_title，绝不覆盖用户手动值。
ALTER TABLE books ADD COLUMN display_title_user_set INTEGER NOT NULL DEFAULT 0
  CHECK (display_title_user_set IN (0, 1));

CREATE TABLE metadata_providers (
  id TEXT PRIMARY KEY CHECK (length(id) = 32 AND id NOT GLOB '*[^0-9A-Fa-f]*'),
  name TEXT NOT NULL UNIQUE
    CHECK (length(name) BETWEEN 1 AND 100 AND instr(name, char(0)) = 0),
  base_url TEXT NOT NULL
    CHECK (length(base_url) BETWEEN 1 AND 500 AND instr(base_url, char(0)) = 0),
  auth_header TEXT NULL
    CHECK (auth_header IS NULL OR length(auth_header) BETWEEN 1 AND 200),
  -- 认证值只经服务端读取后用于请求头；API 响应不返回，日志不记录。
  auth_value TEXT NULL
    CHECK (auth_value IS NULL OR length(auth_value) BETWEEN 1 AND 2000),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  priority INTEGER NOT NULL DEFAULT 100 CHECK (priority BETWEEN 0 AND 100000),
  allow_private INTEGER NOT NULL DEFAULT 0 CHECK (allow_private IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_metadata_providers_enabled_priority
  ON metadata_providers (enabled, priority, name);

CREATE TABLE metadata_field_priority (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE metadata_cache (
  query_key TEXT NOT NULL CHECK (length(query_key) BETWEEN 1 AND 500),
  source TEXT NOT NULL CHECK (length(source) BETWEEN 1 AND 100),
  response_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (query_key, source)
);

CREATE INDEX idx_metadata_cache_fetched
  ON metadata_cache (fetched_at);
