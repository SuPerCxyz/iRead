CREATE TABLE publications (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 kind TEXT NOT NULL CHECK(kind IN ('article','docs','novel','comic','source')),
 title TEXT NOT NULL, url TEXT NOT NULL, selector TEXT NOT NULL, body_selector TEXT NOT NULL,
 paused INTEGER NOT NULL DEFAULT 0, checked INTEGER NOT NULL DEFAULT 0,
 issue TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 1,
 UNIQUE(kind,url)
);
CREATE TABLE publication_parts (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 publication INTEGER NOT NULL REFERENCES publications(id) ON DELETE CASCADE,
 url TEXT NOT NULL, title TEXT NOT NULL, ordinal INTEGER NOT NULL, body TEXT NOT NULL DEFAULT '',
 finished INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1,
 book_id TEXT REFERENCES books(id) ON DELETE SET NULL, UNIQUE(publication,url)
);
CREATE TABLE publication_history(
 part INTEGER NOT NULL REFERENCES publication_parts(id) ON DELETE CASCADE,
 book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
 PRIMARY KEY(part,book_id)
);
CREATE TRIGGER publication_previous AFTER UPDATE OF book_id ON publication_parts
WHEN OLD.book_id IS NOT NULL AND NEW.book_id IS NOT OLD.book_id AND EXISTS(SELECT 1 FROM books WHERE id=OLD.book_id)
BEGIN
 INSERT OR IGNORE INTO publication_history VALUES (OLD.id,OLD.book_id);
END;
