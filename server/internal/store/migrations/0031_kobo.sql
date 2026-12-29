-- 保留已有 OPDS、KOReader 和单书取件码。扩展独立的 Kobo 同步授权。
CREATE TABLE expanded_devices (
 id TEXT PRIMARY KEY CHECK(length(id)=32),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
 token_digest TEXT NOT NULL CHECK(length(token_digest)=64),
 created_at TEXT NOT NULL,
 kind TEXT NOT NULL DEFAULT 'opds' CHECK(kind IN ('opds','koreader','kobo','kobo-sync')),
 book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
 expires_at TEXT
);
INSERT INTO expanded_devices(id,name,token_digest,created_at,kind,book_id,expires_at)
 SELECT id,name,token_digest,created_at,kind,book_id,expires_at FROM reading_devices;
DROP TABLE reading_devices;
ALTER TABLE expanded_devices RENAME TO reading_devices;
CREATE UNIQUE INDEX reading_devices_token ON reading_devices(token_digest);

CREATE TABLE kobo_changes (
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 book_id TEXT NOT NULL UNIQUE REFERENCES books(id) ON DELETE CASCADE
);
CREATE TABLE kobo_deliveries (
 device_id TEXT NOT NULL REFERENCES reading_devices(id) ON DELETE CASCADE,
 book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
 first_seq INTEGER NOT NULL,
 PRIMARY KEY(device_id,book_id)
);
CREATE TABLE kobo_states (
 book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
 device_id TEXT NOT NULL REFERENCES reading_devices(id) ON DELETE CASCADE,
 state TEXT NOT NULL CHECK(json_valid(state))
);
INSERT INTO kobo_changes(book_id) SELECT id FROM books WHERE format='epub';
CREATE TRIGGER kobo_add AFTER INSERT ON books WHEN NEW.format='epub' BEGIN
 INSERT INTO kobo_changes(book_id) VALUES(NEW.id);
END;
CREATE TRIGGER kobo_update AFTER UPDATE OF status,index_version,display_title ON books WHEN NEW.format='epub' BEGIN
 DELETE FROM kobo_changes WHERE book_id=NEW.id;
 INSERT INTO kobo_changes(book_id) VALUES(NEW.id);
END;
CREATE TRIGGER kobo_book_metadata_update AFTER UPDATE ON book_metadata
WHEN EXISTS(SELECT 1 FROM books WHERE id=NEW.book_id AND format='epub') BEGIN
 DELETE FROM kobo_changes WHERE book_id=NEW.book_id;
 INSERT INTO kobo_changes(book_id) VALUES(NEW.book_id);
END;
CREATE TRIGGER kobo_private_books_insert AFTER INSERT ON private_books
WHEN EXISTS(SELECT 1 FROM books WHERE id=NEW.book_id AND format='epub') BEGIN
 DELETE FROM kobo_changes WHERE book_id=NEW.book_id;
 INSERT INTO kobo_changes(book_id) VALUES(NEW.book_id);
END;
CREATE TRIGGER kobo_private_books_delete AFTER DELETE ON private_books
WHEN EXISTS(SELECT 1 FROM books WHERE id=OLD.book_id AND format='epub') BEGIN
 DELETE FROM kobo_changes WHERE book_id=OLD.book_id;
 INSERT INTO kobo_changes(book_id) VALUES(OLD.book_id);
END;
CREATE TRIGGER kobo_book_trash_insert AFTER INSERT ON book_trash
WHEN EXISTS(SELECT 1 FROM books WHERE id=NEW.book_id AND format='epub') BEGIN
 DELETE FROM kobo_changes WHERE book_id=NEW.book_id;
 INSERT INTO kobo_changes(book_id) VALUES(NEW.book_id);
END;
CREATE TRIGGER kobo_book_trash_delete AFTER DELETE ON book_trash
WHEN EXISTS(SELECT 1 FROM books WHERE id=OLD.book_id AND format='epub') BEGIN
 DELETE FROM kobo_changes WHERE book_id=OLD.book_id;
 INSERT INTO kobo_changes(book_id) VALUES(OLD.book_id);
END;
CREATE TRIGGER kobo_kobo_states_insert AFTER INSERT ON kobo_states
WHEN EXISTS(SELECT 1 FROM books WHERE id=NEW.book_id AND format='epub') BEGIN
 DELETE FROM kobo_changes WHERE book_id=NEW.book_id;
 INSERT INTO kobo_changes(book_id) VALUES(NEW.book_id);
END;
CREATE TRIGGER kobo_kobo_states_update AFTER UPDATE ON kobo_states
WHEN EXISTS(SELECT 1 FROM books WHERE id=NEW.book_id AND format='epub') BEGIN
 DELETE FROM kobo_changes WHERE book_id=NEW.book_id;
 INSERT INTO kobo_changes(book_id) VALUES(NEW.book_id);
END;
CREATE TRIGGER kobo_kobo_states_delete AFTER DELETE ON kobo_states
WHEN EXISTS(SELECT 1 FROM books WHERE id=OLD.book_id AND format='epub') BEGIN
 DELETE FROM kobo_changes WHERE book_id=OLD.book_id;
 INSERT INTO kobo_changes(book_id) VALUES(OLD.book_id);
END;
