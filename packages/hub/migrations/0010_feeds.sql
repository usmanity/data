-- Feeds: named data types that a remote computer writes to with a key, at /api/in/<slug>.
-- A key is an api_tokens row with the single scope  feed:<slug>:<device>,  so the device that wrote a reading is
-- decided by the key, never by the payload. Readings are stored as metrics: <prefix>.<field>, source = the device.
CREATE TABLE feeds (
  slug          TEXT PRIMARY KEY
                CHECK (slug GLOB '[a-z]*' AND slug NOT GLOB '*[^a-z0-9-]*' AND length(slug) BETWEEN 2 AND 32),
  label         TEXT NOT NULL,
  prefix        TEXT NOT NULL UNIQUE,          -- metric prefix: the slug with "-" written as "_"
  strict        INTEGER NOT NULL DEFAULT 0,    -- 1: only the declared fields are stored; 0: new numeric fields are learned
  fields        TEXT NOT NULL DEFAULT '{}',    -- JSON {"cycles": {"unit": null}, ...}: the numeric fields known so far
  view          TEXT,                          -- name of a dedicated page view; NULL means the generic feed tile
  created_at    INTEGER NOT NULL DEFAULT (unixepoch()),
  last_write_at INTEGER
);
