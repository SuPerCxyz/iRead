CREATE TABLE document_positions (
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  file_version TEXT NOT NULL,
  preview_version TEXT NOT NULL,
  position TEXT NOT NULL CHECK (json_valid(position)),
  revision INTEGER NOT NULL CHECK (revision > 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (book_id, file_version, preview_version)
);
