CREATE TABLE book_manual_metadata_fields (
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  field TEXT NOT NULL CHECK (field IN (
    'subtitle', 'authors', 'publisher', 'publishedAt', 'language', 'identifier', 'series', 'seriesIndex'
  )),
  PRIMARY KEY (book_id, field)
);
