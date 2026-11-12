-- Interest per account per month. Amounts are integer cents in USD.
-- kind "charged": interest a card actually posted that month (summed from Monarch transactions).
-- kind "estimated": balance x APR / 12 for loans whose interest isn't a separate transaction.
CREATE TABLE interest_monthly (
  month         TEXT NOT NULL         -- "YYYY-MM", the month the charge posted
                CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]'),
  account       TEXT NOT NULL,        -- e.g. "Prime Visa", "SoFi Personal Loan"
  kind          TEXT NOT NULL CHECK (kind IN ('charged', 'estimated')),
  amount_cents  INTEGER NOT NULL,
  apr           REAL,                 -- percent, when known (estimates always have one)
  balance_cents INTEGER,              -- what the estimate was based on
  source        TEXT NOT NULL,        -- e.g. "monarch"
  note          TEXT,
  created_at    INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at    INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (month, account)
);
