import { WELLS } from "./wells";

export interface IngestReading {
  well_id: string;
  ts: number; // unix seconds
  power_w: number;
}

// Bulk insert readings. Ignores exact duplicates (well_id + ts).
export async function insertReadings(
  db: D1Database,
  rows: IngestReading[],
): Promise<number> {
  if (rows.length === 0) return 0;

  const stmt = db.prepare(
    "INSERT OR IGNORE INTO readings (well_id, ts, power_w) VALUES (?, ?, ?)",
  );
  const batch = rows.map((r) => stmt.bind(r.well_id, r.ts, r.power_w));
  await db.batch(batch);
  return rows.length;
}

export interface BucketPoint {
  bucket: number; // unix seconds, start of bucket
  avg_w: number;
}

export interface SeriesResult {
  well_id: string;
  name: string;
  points: BucketPoint[];
  kwh: number; // integrated energy over the window
}

/**
 * Bucketed read. Groups readings into fixed-size time buckets and returns the
 * average power per bucket for each well. kWh is estimated by integrating the
 * per-bucket average power across the bucket duration.
 */
export async function getSeries(
  db: D1Database,
  opts: { from: number; to: number; bucketSec: number; wellIds: string[] },
): Promise<SeriesResult[]> {
  const { from, to, bucketSec, wellIds } = opts;
  const bucketHours = bucketSec / 3600;

  const placeholders = wellIds.map(() => "?").join(",");
  const sql = `
    SELECT
      well_id,
      (ts / ?) * ? AS bucket,
      AVG(power_w) AS avg_w
    FROM readings
    WHERE ts >= ? AND ts < ? AND well_id IN (${placeholders})
    GROUP BY well_id, bucket
    ORDER BY bucket ASC
  `;

  const { results } = await db
    .prepare(sql)
    .bind(bucketSec, bucketSec, from, to, ...wellIds)
    .all<{ well_id: string; bucket: number; avg_w: number }>();

  const byWell = new Map<string, BucketPoint[]>();
  for (const id of wellIds) byWell.set(id, []);
  for (const row of results) {
    byWell.get(row.well_id)?.push({ bucket: row.bucket, avg_w: row.avg_w });
  }

  return wellIds.map((id) => {
    const points = byWell.get(id) ?? [];
    const kwh = points.reduce((sum, p) => sum + (p.avg_w * bucketHours) / 1000, 0);
    const name = WELLS.find((w) => w.id === id)?.name ?? id;
    return { well_id: id, name, points, kwh };
  });
}
