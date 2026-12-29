-- 只保留路径和文件身份的摘要。删除原件时自动停止使用旧的扫描记录。
CREATE TABLE import_index (
 path_digest TEXT PRIMARY KEY NOT NULL,
 identity TEXT NOT NULL,
 book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE
);
