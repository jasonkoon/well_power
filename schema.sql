-- Well Power Monitor schema (Cloudflare D1 / SQLite)

CREATE TABLE IF NOT EXISTS readings (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  well_id    TEXT    NOT NULL,           -- e.g. 'north_well', 'south_well'
  ts         INTEGER NOT NULL,           -- unix epoch SECONDS (UTC)
  power_w    REAL    NOT NULL,           -- combined instantaneous power (watts)
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

-- Primary access pattern: a well's series within a time range.
CREATE INDEX IF NOT EXISTS idx_readings_well_ts ON readings (well_id, ts);
CREATE INDEX IF NOT EXISTS idx_readings_ts      ON readings (ts);

-- Prevent exact-duplicate pushes (same well + same second).
CREATE UNIQUE INDEX IF NOT EXISTS uq_readings_well_ts ON readings (well_id, ts);
