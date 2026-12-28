-- Margin loan snapshots for a brokerage account, one row per account per day. Amounts are integer cents in USD.
-- margin_used_cents is the amount borrowed as a positive number. Some readings only have the debt (older ones
-- logged by hand), so every other figure is optional.
CREATE TABLE margin_snapshots (
  day                 TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  account             TEXT NOT NULL,        -- last 4 digits of the account, e.g. "1234"
  margin_used_cents   INTEGER NOT NULL CHECK (margin_used_cents >= 0),
  margin_limit_cents  INTEGER,              -- broker's total margin limit, when known
  buying_power_cents  INTEGER,              -- can be negative during a margin call
  account_value_cents INTEGER,              -- holdings minus the margin loan
  buffer_pct          REAL,                 -- broker's maintenance buffer, percent
  apr                 REAL,                 -- margin rate, percent, when known
  source              TEXT NOT NULL,        -- "robinhood" (read from the API) or "manual"
  note                TEXT,
  created_at          INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at          INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (day, account)
);
