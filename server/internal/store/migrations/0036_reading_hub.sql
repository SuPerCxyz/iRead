CREATE TABLE reading_plans (
  scope TEXT PRIMARY KEY,
  minutes INTEGER NOT NULL CHECK(minutes BETWEEN 1 AND 1440),
  end_day TEXT NOT NULL
);
CREATE TABLE edition_links (
  book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  work TEXT NOT NULL,
  preferred INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX preferred_edition ON edition_links(work) WHERE preferred=1;
CREATE TABLE review_schedule (
  annotation INTEGER PRIMARY KEY REFERENCES reading_annotations(id) ON DELETE CASCADE,
  due TEXT NOT NULL
);
