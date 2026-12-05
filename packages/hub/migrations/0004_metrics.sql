-- Generic time series: any device or service ("source") reports numeric metrics over time.
-- Computers, phones and the home network all use this; monthly, money-specific data keeps its own tables.

-- Where samples come from. `label` is the real name and never leaves the hub; `public_label` is what the
-- public summary shows ("Linux workstation", not the hostname).
CREATE TABLE sources (
  id           TEXT PRIMARY KEY
               CHECK (id GLOB '[a-z]*' AND id NOT GLOB '*[^a-z0-9-]*' AND id NOT IN ('sources', 'compact')),
  label        TEXT NOT NULL,
  public_label TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('computer', 'phone', 'network')),
  public       INTEGER NOT NULL DEFAULT 1,   -- 0 keeps the whole source out of the public summary
  sort         INTEGER NOT NULL DEFAULT 0,
  last_seen_at INTEGER,                      -- unix seconds of the last accepted batch
  created_at   INTEGER NOT NULL DEFAULT (unixepoch())
);

-- What each metric means. A metric reported for the first time is added here as private, so
-- nothing becomes public by accident: flip `public` to 1 on purpose.
CREATE TABLE metric_catalog (
  metric TEXT PRIMARY KEY,                   -- e.g. "disk.root.used_pct"
  label  TEXT NOT NULL,
  unit   TEXT,                               -- "%", "°C", "s", "ms", ...
  public INTEGER NOT NULL DEFAULT 0,
  sort   INTEGER NOT NULL DEFAULT 100
);

-- Raw samples: 5-minute resolution, kept 7 days, then rolled into metric_hourly (POST /api/metrics/compact).
-- (source, metric, ts) is the key, so a retried push can't duplicate a sample.
CREATE TABLE metric_samples (
  source TEXT NOT NULL REFERENCES sources (id),
  metric TEXT NOT NULL,
  ts     INTEGER NOT NULL,                   -- unix seconds
  value  REAL NOT NULL,
  unit   TEXT,
  tags   TEXT,                               -- optional JSON; never shown publicly
  PRIMARY KEY (source, metric, ts)
) WITHOUT ROWID;

-- Hourly rollups, kept a year.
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

INSERT INTO sources (id, label, public_label, kind, sort) VALUES
  ('abbey',        'abbey',        'Linux workstation', 'computer', 10),
  ('macbook',      'MacBook',      'Laptop',            'computer', 20),
  ('iphone',       'iPhone',       'Phone',             'phone',    30),
  ('home-network', 'Home network', 'Home network',      'network',  40);

INSERT INTO metric_catalog (metric, label, unit, public, sort) VALUES
  ('cpu.temp_c',        'CPU temperature', '°C', 1, 10),
  ('mem.pressure_pct',  'Memory pressure', '%',  1, 20),
  ('mem.used_pct',      'Memory used',     '%',  1, 30),
  ('disk.root.used_pct','Disk used',       '%',  1, 40),
  ('disk.nas.used_pct', 'Storage used',    '%',  1, 50),
  ('cpu.load1',         'Load average (1 min)', NULL, 0, 100),
  ('swap.used_pct',     'Swap used',       '%',  0, 100),
  ('uptime_s',          'Uptime',          's',  0, 100),
  ('services.failed',   'Failed services', NULL, 0, 100),
  ('battery.pct',       'Battery',         '%',  0, 100),
  ('battery.charging',  'Charging',        NULL, 0, 100);
