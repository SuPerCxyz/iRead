CREATE TABLE search_books (
  book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  file_version TEXT NOT NULL,
  index_version INTEGER NOT NULL
);
CREATE TABLE search_passages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id TEXT NOT NULL REFERENCES search_books(book_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('line','chapter','page')),
  number INTEGER NOT NULL CHECK(number>=1),
  content TEXT NOT NULL
);
CREATE INDEX search_passages_book ON search_passages(book_id);
CREATE VIRTUAL TABLE search_text USING fts5(content,content='search_passages',content_rowid='id',tokenize='trigram');
CREATE TRIGGER search_text_insert AFTER INSERT ON search_passages
BEGIN
  INSERT INTO search_text(rowid,content) VALUES(NEW.id,NEW.content);
END;
CREATE TRIGGER search_text_delete AFTER DELETE ON search_passages
BEGIN
  INSERT INTO search_text(search_text,rowid,content) VALUES('delete',OLD.id,OLD.content);
END;
