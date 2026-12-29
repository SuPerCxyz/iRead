ALTER TABLE reading_annotations ADD COLUMN color TEXT NOT NULL DEFAULT 'yellow'
  CHECK (color IN ('yellow', 'green', 'blue', 'pink'));
