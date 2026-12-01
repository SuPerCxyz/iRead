ALTER TABLE book_metadata ADD COLUMN description TEXT;

ALTER TABLE book_manual_metadata_fields RENAME TO book_manual_metadata_fields_0010;
CREATE TABLE book_manual_metadata_fields (
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  field TEXT NOT NULL CHECK (field IN (
    'subtitle', 'authors', 'publisher', 'publishedAt', 'language', 'identifier', 'series', 'seriesIndex', 'description'
  )),
  PRIMARY KEY (book_id, field)
);
INSERT INTO book_manual_metadata_fields (book_id, field)
SELECT book_id, field FROM book_manual_metadata_fields_0010;
DROP TABLE book_manual_metadata_fields_0010;

CREATE TABLE book_reviews (
  book_id TEXT NOT NULL PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  rating INTEGER CHECK (rating IS NULL OR (typeof(rating) = 'integer' AND rating BETWEEN 1 AND 5)),
  review TEXT CHECK (review IS NULL OR (length(review) BETWEEN 1 AND 10000 AND instr(review, char(0)) = 0))
);

CREATE INDEX idx_reading_sessions_book_ended
  ON reading_sessions (book_id, ended_at DESC, session_id DESC);
