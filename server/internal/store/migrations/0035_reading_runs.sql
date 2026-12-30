-- 保留每次心跳与原有统计。旧记录没有可靠的会话身份或页码。
ALTER TABLE reading_sessions ADD COLUMN run_id TEXT
    CHECK (run_id IS NULL OR (length(run_id) BETWEEN 1 AND 64 AND run_id NOT GLOB '*[^a-zA-Z0-9_-]*'));
ALTER TABLE reading_sessions ADD COLUMN start_page INTEGER
    CHECK (start_page IS NULL OR start_page BETWEEN 1 AND 2147483647);
ALTER TABLE reading_sessions ADD COLUMN end_page INTEGER
    CHECK (end_page IS NULL OR end_page BETWEEN 1 AND 2147483647);

CREATE UNIQUE INDEX idx_reading_run_segment
    ON reading_sessions (book_id, run_id, started_at, ended_at)
    WHERE run_id IS NOT NULL;
