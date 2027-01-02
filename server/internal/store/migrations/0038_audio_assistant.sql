CREATE TABLE audio_tracks (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 album TEXT NOT NULL, title TEXT NOT NULL, media TEXT NOT NULL,
 bytes INTEGER NOT NULL DEFAULT 0, seconds REAL NOT NULL DEFAULT 0,
 touched INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
 UNIQUE(album,title)
);
CREATE TABLE audio_chunks (
 track INTEGER NOT NULL REFERENCES audio_tracks(id) ON DELETE CASCADE,
 part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(track,part)
);
DROP TRIGGER trim_content_access_log;
DROP INDEX content_access_book;
ALTER TABLE content_access_log RENAME TO prior_access_log;
CREATE TABLE content_access_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK(action IN ('metadata','candidates','cover','translation','siyuan','assistant')),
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
