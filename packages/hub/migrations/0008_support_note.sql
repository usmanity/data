-- An optional private note per support-level update ("long call with a friend"). Never in the public summary.
ALTER TABLE support_log ADD COLUMN note TEXT;
