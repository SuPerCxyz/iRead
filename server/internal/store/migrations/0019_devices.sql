CREATE TABLE reading_devices (
 id TEXT PRIMARY KEY CHECK(length(id)=32),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
 token_digest TEXT NOT NULL CHECK(length(token_digest)=64),
 created_at TEXT NOT NULL
);
