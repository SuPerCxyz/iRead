CREATE TABLE book_tags(
 book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
 tag TEXT NOT NULL CHECK(length(tag) BETWEEN 1 AND 60),
 PRIMARY KEY(book_id,tag)
);
CREATE INDEX idx_book_tags_tag ON book_tags(tag,book_id);
