ALTER TABLE content_privacy ADD COLUMN siyuan_target TEXT NOT NULL DEFAULT '';
DROP TRIGGER trim_content_access_log;
DROP INDEX content_access_book;
ALTER TABLE content_access_log RENAME TO prior_access_log;
CREATE TABLE content_access_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK(action IN ('metadata','candidates','cover','translation','siyuan')),
  allowed INTEGER NOT NULL CHECK(allowed IN (0,1)),
  created_at TEXT NOT NULL
);
INSERT INTO content_access_log SELECT * FROM prior_access_log;
DROP TABLE prior_access_log;
CREATE INDEX content_access_book ON content_access_log(book_id);
CREATE TRIGGER trim_content_access_log AFTER INSERT ON content_access_log
BEGIN
  DELETE FROM content_access_log WHERE id <= NEW.id-500;
END;
