# Plan: Retention + Downsampling (deferred)

**Status:** Planned, not implemented. The app currently runs **raw-only**
(Option 1): one `readings` table, no pruning, no rollups. This document is the
implementation plan for when query-read cost or history depth makes rollups
worthwhile.

## When to actually do this

Implement when **any** of these is true:

- D1 **rows-read** approaches the daily limit (free tier ~5M/day). A wide
  range refreshed by several neighbors scans raw 1-min rows each load.
- You want **multi-year history** but don't want to scan ~1M rows/year per
  query.
- The `readings` table grows past a size where range scans feel slow.

Until then, the only safety net worth adding is a raw-retention prune (see
"Phase 0").

## Data rates (for sizing)

- Ingest: 1 push/min × 2 wells = **2,880 raw rows/day ≈ 1.05M/year**.
- After rollup: hourly = 48 rows/day; daily = 2 rows/day.

## Target architecture: tiered tables

| Table | Resolution | Retained | Source for queries |
|-------|-----------|----------|--------------------|
| `readings` (exists) | 1 min | 14 days (after Phase 0) | ranges ≤ ~2 days |
| `readings_daily` | 1 day | forever | ranges > ~90 days |
| `readings_hourly` *(optional)* | 1 hour | ~1 year | ranges ≤ ~90 days |

Recommendation for this scale: **skip hourly initially**. Ship raw + daily.
Add hourly only if 1-day resolution is too coarse for the 2–90 day window.

## Rollup table schema

Store aggregates (not just average) so charts + stats reconstruct correctly and
energy totals stay exact after raw data is pruned.

```sql
CREATE TABLE IF NOT EXISTS readings_daily (
  well_id  TEXT    NOT NULL,
  bucket   INTEGER NOT NULL,   -- unix seconds, start of UTC day
  avg_w    REAL,               -- average power across the day
  max_w    REAL,               -- preserves peaks (avg hides them)
  min_w    REAL,
  kwh      REAL,               -- pre-computed energy for the day
  samples  INTEGER,            -- raw rows that rolled up (data-quality signal)
  PRIMARY KEY (well_id, bucket)
);

-- If/when hourly is added, same shape with bucket = start of hour:
-- CREATE TABLE readings_hourly (... PRIMARY KEY (well_id, bucket));
```

**Why store `kwh` per bucket:** once raw rows are pruned, an `avg_w`-only
rollup can't reproduce exact energy for old ranges (gaps/idle periods bias it).
Pre-computing `kwh` at rollup time keeps long-range totals correct and cheap.

**Why `max_w`:** the frontend shows "peak power"; an average-only rollup would
make historical peaks silently shrink.

## Rollup job (Cloudflare Cron Trigger)

Runs on the **same Worker** — no extra infra.

```toml
# wrangler.toml
[triggers]
crons = ["15 0 * * *"]   # 00:15 UTC daily — roll up the day that just ended
```

```ts
// src/index.ts — add a scheduled handler alongside fetch
export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledController, env: Bindings) {
    await rollupDay(env.DB);   // aggregate previous full UTC day
    await pruneRaw(env.DB);    // delete raw rows older than retention window
  },
};
```

### Rollup query (idempotent)

`INSERT OR REPLACE` keyed on `(well_id, bucket)` makes the job safe to re-run
and easy to backfill.

```sql
INSERT OR REPLACE INTO readings_daily
  (well_id, bucket, avg_w, max_w, min_w, kwh, samples)
SELECT
  well_id,
  (ts/86400)*86400 AS bucket,
  AVG(power_w),
  MAX(power_w),
  MIN(power_w),
  -- kWh = avg power × hours covered by samples (assumes ~1 sample/min)
  AVG(power_w) * (COUNT(*) * 60.0 / 3600.0) / 1000.0,
  COUNT(*)
FROM readings
WHERE ts >= :day_start AND ts < :day_end
GROUP BY well_id, bucket;
```

`:day_start` = start of previous UTC day, `:day_end` = start of current UTC day.

### Prune (Phase 0 — can ship independently of rollups)

```sql
DELETE FROM readings WHERE ts < :cutoff;   -- cutoff = now - retention_seconds
```

Choose the raw window deliberately: pruning is **irreversible** — once raw rows
are gone you cannot re-derive finer-than-daily resolution. Suggested: keep raw
**14 days** (after daily rollups exist) or **90 days** if running prune-only
without rollups.

## Read path: tier selection

Extend the existing bucket auto-sizing in `GET /api/readings` to also pick the
**source table**. Output JSON shape stays identical, so `public/index.html`
needs **no changes**.

```
span = to - from
if span <= 2 days        -> readings        (raw, bucket as today)
else if span <= 90 days  -> readings_hourly (if present) else readings_daily
else                     -> readings_daily
```

`getSeries()` in `src/db.ts` gains a `table` + per-table column mapping:

- raw table: aggregate on the fly (`AVG(power_w)` grouped by computed bucket),
  compute `kwh` as it does today.
- rollup tables: rows are **already bucketed** — select `bucket`, `avg_w`, and
  **sum the stored `kwh`** for the window total instead of re-integrating.

A "last year" query then reads ~365 rows instead of ~1M.

## Migration / rollout steps

1. **Phase 0 (optional, ship anytime):** add cron + `pruneRaw` only. No schema
   change beyond keeping `readings`. Set generous retention (e.g. 90d).
2. **Add `readings_daily`** table to `schema.sql`; run `db:init:remote`.
3. **Backfill** existing raw history into `readings_daily` by running the
   rollup query per past day (one-off script or repeated `wrangler d1 execute`).
4. **Deploy `scheduled` handler** + daily cron.
5. **Update `getSeries()`** for tier selection; verify chart unchanged.
6. **Tighten raw retention** to 14d once daily rollups are confirmed populating.
7. *(Optional later)* add `readings_hourly` + an hourly cron if daily is too
   coarse for the mid-range.

## Idempotency / safety notes

- Rollups use `INSERT OR REPLACE` on `(well_id, bucket)` → re-runnable.
- Run the **rollup before the prune** in `scheduled` so you never delete raw
  rows that haven't been aggregated yet.
- Keep `samples` per bucket to spot ingest gaps (a day with `samples` far below
  1440 means HA missed pushes — useful for trusting old totals).
- All bucketing is UTC to match stored `ts`.
