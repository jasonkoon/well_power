-- Local dev seed: ~48h of synthetic readings every 5 min for both wells.
-- Run after schema: npm run db:seed:local
WITH RECURSIVE t(n) AS (
  SELECT 0
  UNION ALL
  SELECT n + 1 FROM t WHERE n < 576           -- 576 * 5min = 48h
)
INSERT OR IGNORE INTO readings (well_id, ts, power_w)
SELECT
  w.id,
  (unixepoch() - (576 - n) * 300) AS ts,
  -- a wavy pumping pattern with some per-well offset and noise
  CASE WHEN abs(random() % 100) < 35 THEN 0          -- pump idle ~35% of time
       ELSE 600 + (w.base) + 250 * abs(sin(n / 18.0))
            + (abs(random() % 120) - 60)
  END AS power_w
FROM t
JOIN (SELECT 'north_well' AS id, 0 AS base
      UNION ALL SELECT 'south_well', 150) AS w;
