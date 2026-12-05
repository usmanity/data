-- The home-network card shows UniFi's daily speed test. Everything else about the network stays private.
INSERT INTO metric_catalog (metric, label, unit, public, sort) VALUES
  ('net.down_mbps',           'Download speed',     'Mbps', 1, 60),
  ('net.up_mbps',             'Upload speed',       'Mbps', 1, 61),
  ('net.speedtest.latency_ms','Speed test latency', 'ms',   1, 62)
ON CONFLICT (metric) DO UPDATE SET
  label = excluded.label, unit = excluded.unit, public = excluded.public, sort = excluded.sort;
