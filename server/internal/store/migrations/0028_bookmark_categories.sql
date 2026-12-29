ALTER TABLE bookmarks ADD COLUMN category TEXT NOT NULL DEFAULT '' CHECK(length(category)<=60);
