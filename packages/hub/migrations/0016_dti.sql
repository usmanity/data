-- Debt-to-income ratio, one row per month, kept by hand. Amounts are integer cents in USD.
-- debt_payments_cents is the total of required monthly debt payments: mortgage, loans and card minimums.
-- It leaves out living costs (utilities, food, insurance), the brokerage margin loan (no required payment)
-- and cards that belong to a partner. income_cents is the monthly income it is divided by; income_basis
-- says whether that is take-home ("net") or before-tax ("gross") pay.
-- dti_permille is the ratio in tenths of a percent, so 425 means 42.5%.
CREATE TABLE dti_monthly (
  month               TEXT PRIMARY KEY      -- "YYYY-MM"
                      CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]'),
  debt_payments_cents INTEGER NOT NULL CHECK (debt_payments_cents >= 0),
  income_cents        INTEGER NOT NULL CHECK (income_cents > 0),
  income_basis        TEXT NOT NULL DEFAULT 'net' CHECK (income_basis IN ('net', 'gross')),
  dti_permille        INTEGER GENERATED ALWAYS AS (round(debt_payments_cents * 1000.0 / income_cents)) VIRTUAL,
  breakdown           TEXT,                 -- optional JSON object, payment name -> monthly dollars
  source              TEXT NOT NULL,        -- e.g. "manual"
  note                TEXT,
  created_at          INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at          INTEGER NOT NULL DEFAULT (unixepoch())
);
