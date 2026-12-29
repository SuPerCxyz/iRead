CREATE TABLE content_privacy (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  offline INTEGER NOT NULL CHECK (offline IN (0,1))
);
INSERT INTO content_privacy VALUES (1,0);

CREATE TABLE private_books (
  book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE
);

CREATE TABLE content_access_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK(action IN ('metadata','candidates','cover','translation')),
  allowed INTEGER NOT NULL CHECK(allowed IN (0,1)),
  created_at TEXT NOT NULL
);
CREATE INDEX content_access_book ON content_access_log(book_id);

CREATE TRIGGER trim_content_access_log AFTER INSERT ON content_access_log
BEGIN
  DELETE FROM content_access_log WHERE id <= NEW.id-500;
END;
