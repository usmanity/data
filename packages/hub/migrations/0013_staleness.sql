-- How long a reading stays true, and when a device counts as offline. NULL means never: a reading that never goes
-- stale (battery cycles) always shows its last value, and a device with no limit is never marked offline.
ALTER TABLE metric_catalog ADD COLUMN stale_after_s INTEGER;
ALTER TABLE sources ADD COLUMN offline_after_s INTEGER;

-- abbey's collector reports every 5 minutes: three missed reports and a reading is unknown.
UPDATE metric_catalog SET stale_after_s = 900 WHERE metric IN
  ('cpu.temp_c', 'mem.pressure_pct', 'mem.used_pct', 'disk.root.used_pct', 'disk.nas.used_pct',
   'cpu.load1', 'swap.used_pct', 'uptime_s', 'services.failed');
-- UniFi runs its speed test about once a day: 36 hours means a run was missed.
UPDATE metric_catalog SET stale_after_s = 129600 WHERE metric IN ('net.down_mbps', 'net.up_mbps', 'net.speedtest.latency_ms');

-- A device is offline when it has not checked in (sources.last_seen_at) for this long. The home network checks in
-- every 5 minutes with its ping and client counts, even though its speed test is daily.
UPDATE sources SET offline_after_s = 900 WHERE id IN ('abbey', 'home-network');
