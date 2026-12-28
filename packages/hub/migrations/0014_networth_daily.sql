-- Net worth once a day (the networth-daily job on abbey reads it from Monarch). The monthly networth_snapshots stay the
-- long record; this is what makes an exact "last 90 days" rate possible.
CREATE TABLE networth_daily (
  day             TEXT PRIMARY KEY CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  net_worth_cents INTEGER NOT NULL,
  source          TEXT NOT NULL DEFAULT 'monarch',
  updated_at      INTEGER NOT NULL DEFAULT (unixepoch())
) WITHOUT ROWID;
