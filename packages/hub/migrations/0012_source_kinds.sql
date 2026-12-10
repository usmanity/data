-- A source can be more than a computer, phone or network: an online account, an app, a vehicle, a sensor. SQLite can only change a
-- CHECK by rebuilding the table, and `sources` is referenced by metric_samples and metric_hourly, which blocks dropping it
-- (SQLite counts the orphaned rows as pending violations even when checks are deferred; PRAGMA foreign_keys cannot be switched
-- off inside a migration). So: rebuild the two referencing tables WITHOUT the reference first, rebuild `sources` while nothing
-- refers to it, then rebuild the two tables again WITH the reference. The data is copied through, and the final schema is the
-- old one except for the longer list of kinds.

-- 1. The referencing tables, without the reference (their rows wait in *_tmp)
CREATE TABLE metric_samples_tmp (
  source TEXT NOT NULL, metric TEXT NOT NULL, ts INTEGER NOT NULL, value REAL NOT NULL, unit TEXT, tags TEXT,
  PRIMARY KEY (source, metric, ts)
) WITHOUT ROWID;
INSERT INTO metric_samples_tmp SELECT source, metric, ts, value, unit, tags FROM metric_samples;
DROP TABLE metric_samples;
CREATE TABLE metric_hourly_tmp (
  source TEXT NOT NULL, metric TEXT NOT NULL, hour_ts INTEGER NOT NULL, avg REAL NOT NULL, min REAL NOT NULL, max REAL NOT NULL, n INTEGER NOT NULL,
  PRIMARY KEY (source, metric, hour_ts)
) WITHOUT ROWID;
INSERT INTO metric_hourly_tmp SELECT source, metric, hour_ts, avg, min, max, n FROM metric_hourly;
DROP TABLE metric_hourly;

-- 2. `sources`, with the longer list of kinds
CREATE TABLE sources_new (
  id           TEXT PRIMARY KEY
               CHECK (id GLOB '[a-z]*' AND id NOT GLOB '*[^a-z0-9-]*' AND id NOT IN ('sources', 'compact')),
  label        TEXT NOT NULL,
  public_label TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('computer', 'phone', 'network', 'account', 'app', 'vehicle', 'sensor')),
  public       INTEGER NOT NULL DEFAULT 1,   -- 0 keeps the whole source out of the public summary
  sort         INTEGER NOT NULL DEFAULT 0,
  last_seen_at INTEGER,                      -- unix seconds of the last accepted batch
  created_at   INTEGER NOT NULL DEFAULT (unixepoch())
);
INSERT INTO sources_new (id, label, public_label, kind, public, sort, last_seen_at, created_at)
  SELECT id, label, public_label, kind, public, sort, last_seen_at, created_at FROM sources;
DROP TABLE sources;
ALTER TABLE sources_new RENAME TO sources;

-- 3. The referencing tables again, with the reference to the new `sources`
CREATE TABLE metric_samples (
  source TEXT NOT NULL REFERENCES sources (id),
  metric TEXT NOT NULL,
  ts     INTEGER NOT NULL,                   -- unix seconds
  value  REAL NOT NULL,
  unit   TEXT,
  tags   TEXT,                               -- optional JSON; never shown publicly
  PRIMARY KEY (source, metric, ts)
) WITHOUT ROWID;
INSERT INTO metric_samples SELECT source, metric, ts, value, unit, tags FROM metric_samples_tmp;
DROP TABLE metric_samples_tmp;
CREATE TABLE metric_hourly (
  source  TEXT NOT NULL REFERENCES sources (id),
  metric  TEXT NOT NULL,
  hour_ts INTEGER NOT NULL,                  -- unix seconds, start of the hour
  avg     REAL NOT NULL,
  min     REAL NOT NULL,
  max     REAL NOT NULL,
  n       INTEGER NOT NULL,
  PRIMARY KEY (source, metric, hour_ts)
) WITHOUT ROWID;
INSERT INTO metric_hourly SELECT source, metric, hour_ts, avg, min, max, n FROM metric_hourly_tmp;
DROP TABLE metric_hourly_tmp;
