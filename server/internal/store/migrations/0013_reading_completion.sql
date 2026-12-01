CREATE TABLE reading_completions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  completed_at TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('manual', 'progress', 'legacy')),
  manual_active INTEGER NOT NULL DEFAULT 0 CHECK (manual_active IN (0, 1) AND (manual_active = 0 OR source = 'manual'))
);
CREATE UNIQUE INDEX idx_reading_completions_active_manual ON reading_completions (book_id) WHERE manual_active = 1;
CREATE INDEX idx_reading_completions_book ON reading_completions (book_id);

-- 旧版以最后进度保存时间近似年度完成。保留该既有证据，不构造阅读会话。
INSERT INTO reading_completions (book_id, completed_at, source)
SELECT rp.book_id, rp.updated_at, 'legacy'
FROM reading_progress rp LEFT JOIN book_metadata m ON m.book_id = rp.book_id
WHERE julianday(rp.updated_at) IS NOT NULL AND (rp.progress_percent >= 99.5 OR (
  m.page_count > 0 AND rp.locator_type IN ('pdf-page', 'comic-page')
  AND typeof(json_extract(rp.locator_payload, '$.page')) = 'integer'
  AND json_extract(rp.locator_payload, '$.page') >= m.page_count
));

CREATE TABLE reading_restarts (
  book_id TEXT NOT NULL PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  file_version TEXT NOT NULL,
  start_revision INTEGER NOT NULL CHECK (start_revision >= 1),
  start_locator_type TEXT NOT NULL,
  start_locator TEXT NOT NULL
);
