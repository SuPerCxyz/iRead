-- 网络小说没有本地原件。书架、来源和阅读记录与文件书库分开。
CREATE TABLE novel_sites (
 site TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
);
CREATE TABLE novels (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT NOT NULL, summary TEXT NOT NULL,
 source_id TEXT NOT NULL, updated_at TEXT NOT NULL,
 chapter_id TEXT NOT NULL DEFAULT '', position REAL NOT NULL DEFAULT 0 CHECK(position BETWEEN 0 AND 1),
 anchor TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 0, read_at TEXT NOT NULL DEFAULT '',
 prefs TEXT NOT NULL DEFAULT '{}', prefs_revision INTEGER NOT NULL DEFAULT 0,
 FOREIGN KEY(source_id,id) REFERENCES novel_sources(id,novel_id) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE novel_sources (
 id TEXT PRIMARY KEY, novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
 site TEXT NOT NULL, url TEXT NOT NULL UNIQUE, title TEXT NOT NULL, author TEXT NOT NULL,
 partial INTEGER NOT NULL, manual INTEGER NOT NULL, checked_at TEXT NOT NULL, last_error TEXT NOT NULL DEFAULT '',
 UNIQUE(id,novel_id)
);
CREATE INDEX novel_sources_by_book ON novel_sources(novel_id);
CREATE TABLE novel_chapters (
 id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES novel_sources(id) ON DELETE CASCADE,
 url TEXT NOT NULL, title TEXT NOT NULL, ordinal INTEGER NOT NULL, locked INTEGER NOT NULL,
 local_only INTEGER NOT NULL DEFAULT 0 CHECK(local_only IN (0,1)),
 UNIQUE(source_id,url)
);
CREATE INDEX novel_chapters_order ON novel_chapters(source_id,ordinal);
CREATE TABLE novel_text (
 chapter_id TEXT PRIMARY KEY REFERENCES novel_chapters(id) ON DELETE CASCADE,
 body TEXT NOT NULL, hash TEXT NOT NULL, manual INTEGER NOT NULL
);
CREATE TABLE novel_marks (
 id TEXT PRIMARY KEY, chapter_id TEXT NOT NULL REFERENCES novel_chapters(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('bookmark','highlight','note')), position REAL NOT NULL CHECK(position BETWEEN 0 AND 1),
 quote TEXT NOT NULL, note TEXT NOT NULL, color TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX novel_marks_by_chapter ON novel_marks(chapter_id);
