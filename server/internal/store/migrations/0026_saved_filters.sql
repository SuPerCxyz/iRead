CREATE TABLE saved_filters (
 id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 60),
 params TEXT NOT NULL CHECK(length(params)<=8192),
 UNIQUE(name,params)
);
