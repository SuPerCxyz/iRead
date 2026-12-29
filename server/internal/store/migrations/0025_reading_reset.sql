-- 每书保留一次可撤销操作和历史最高位置修订，防止旧设备借用重置后的相同修订号。
CREATE TABLE reading_resets (
  book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  file_version TEXT NOT NULL,
  manual_id INTEGER NOT NULL,
  high_revision INTEGER NOT NULL,
  can_undo INTEGER NOT NULL,
  snapshot TEXT NOT NULL CHECK(json_valid(snapshot))
);
CREATE TRIGGER expire_reading_reset AFTER INSERT ON reading_progress BEGIN
  UPDATE reading_resets SET can_undo=0, snapshot='{}' WHERE book_id=NEW.book_id;
END;
CREATE TRIGGER expire_document_reset AFTER INSERT ON document_positions BEGIN
  UPDATE reading_resets SET can_undo=0, snapshot='{}' WHERE book_id=NEW.book_id;
END;
CREATE TRIGGER expire_manual_reset AFTER INSERT ON reading_completions WHEN NEW.manual_active=1 BEGIN
  UPDATE reading_resets SET can_undo=0, snapshot='{}' WHERE book_id=NEW.book_id;
END;
CREATE TRIGGER expire_manual_undo AFTER DELETE ON reading_completions WHEN OLD.manual_active=1 BEGIN
  UPDATE reading_resets SET can_undo=0, snapshot='{}' WHERE book_id=OLD.book_id;
END;
