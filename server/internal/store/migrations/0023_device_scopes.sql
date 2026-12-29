ALTER TABLE reading_devices ADD COLUMN kind TEXT NOT NULL DEFAULT 'opds' CHECK(kind IN ('opds','koreader','kobo'));
ALTER TABLE reading_devices ADD COLUMN book_id TEXT REFERENCES books(id) ON DELETE CASCADE;
ALTER TABLE reading_devices ADD COLUMN expires_at TEXT;
CREATE UNIQUE INDEX reading_devices_token ON reading_devices(token_digest);
CREATE TABLE kosync_progress (
  owner_id TEXT NOT NULL REFERENCES reading_devices(id) ON DELETE CASCADE,
  document TEXT NOT NULL,
  body TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(owner_id,document)
);
CREATE INDEX kosync_recent ON kosync_progress(owner_id,updated_at DESC);
