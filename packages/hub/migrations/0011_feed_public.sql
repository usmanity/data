-- A feed is private until some of its devices are published (`data publish <feed> --source <device>`). The public page
-- shows only the published devices of a feed, each under its public_label, as the latest value and a daily line;
-- hostnames and hourly detail never go public. The private view shows every device.
ALTER TABLE feeds ADD COLUMN public_devices TEXT NOT NULL DEFAULT '[]';  -- JSON array of device ids
