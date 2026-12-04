-- Host disk space utilization metrics and mount breakdown.
ALTER TABLE nodes ADD COLUMN disk_mount TEXT NOT NULL DEFAULT '/';
ALTER TABLE nodes ADD COLUMN disk_total_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE nodes ADD COLUMN disk_used_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE nodes ADD COLUMN disk_avail_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE nodes ADD COLUMN disk_percent REAL NOT NULL DEFAULT -1;
ALTER TABLE nodes ADD COLUMN disk_mounts_json TEXT NOT NULL DEFAULT '[]';
