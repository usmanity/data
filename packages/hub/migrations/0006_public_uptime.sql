-- The Linux workstation card shows uptime (counting live on the page) instead of memory pressure.
UPDATE metric_catalog SET public = 0 WHERE metric = 'mem.pressure_pct';
INSERT INTO metric_catalog (metric, label, unit, public, sort) VALUES ('uptime_s', 'Uptime', 's', 1, 20)
ON CONFLICT (metric) DO UPDATE SET label = excluded.label, unit = excluded.unit, public = excluded.public, sort = excluded.sort;
