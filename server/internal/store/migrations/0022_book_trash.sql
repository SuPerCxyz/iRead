-- 只改变列表可见性，不移动或删除用户原件和历史。
CREATE TABLE book_trash (
  book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  removed_at TEXT NOT NULL
);
CREATE VIEW active_books AS
  SELECT b.* FROM books b WHERE NOT EXISTS(SELECT 1 FROM book_trash t WHERE t.book_id=b.id);
