-- Heart rate and steps are public (the page shows the latest hourly average heart rate, and daily step totals).
-- Sleep, screen time and the hourly detail stay private: only the ?extra view reads them.
INSERT INTO metric_catalog (metric, label, unit, public, sort) VALUES
  ('health.heart_rate_bpm',  'Heart rate',          'bpm',   1, 200),
  ('health.resting_hr_bpm',  'Resting heart rate',  'bpm',   1, 201),
  ('health.steps',           'Steps',               'count', 1, 202)
ON CONFLICT (metric) DO UPDATE SET label = excluded.label, unit = excluded.unit, public = excluded.public, sort = excluded.sort;
