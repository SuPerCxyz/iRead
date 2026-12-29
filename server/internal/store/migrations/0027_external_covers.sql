-- 外部封面无法由书籍原件重新生成，随数据库备份，随书籍永久删除。
CREATE TABLE external_covers (
    book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
    resource_id TEXT NOT NULL,
    grid BLOB NOT NULL CHECK(length(grid)>0),
    detail BLOB NOT NULL CHECK(length(detail)>0)
);
