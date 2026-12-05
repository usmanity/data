-- "Support level": how supported I feel right now, 0 (stressed, alone) to 100 (happy, content, healthy).
-- Every update is kept, so there is a history; the latest row is the current level.
CREATE TABLE support_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  level      INTEGER NOT NULL CHECK (level BETWEEN 0 AND 100),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX support_log_created ON support_log (created_at);
