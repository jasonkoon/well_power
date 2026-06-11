import { Hono } from "hono";
import { cors } from "hono/cors";
import { WELLS, isValidWell } from "./wells";
import { getSeries, insertReadings, type IngestReading } from "./db";

type Bindings = {
  DB: D1Database;
  ASSETS: Fetcher;
  INGEST_TOKEN: string;
};

const app = new Hono<{ Bindings: Bindings }>();

app.use("/api/*", cors());

// --- Ingest (token protected) ----------------------------------------------
app.post("/api/ingest", async (c) => {
  const auth = c.req.header("Authorization") ?? "";
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!c.env.INGEST_TOKEN || token !== c.env.INGEST_TOKEN) {
    return c.json({ error: "unauthorized" }, 401);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid json" }, 400);
  }

  // Accept either { readings: [...] } or a single { well_id, power_w, ts? }.
  const raw = Array.isArray((body as any)?.readings)
    ? (body as any).readings
    : [body];

  const now = Math.floor(Date.now() / 1000);
  const rows: IngestReading[] = [];
  for (const r of raw) {
    const well_id = String(r?.well_id ?? "");
    const power_w = Number(r?.power_w);
    let ts = r?.ts != null ? Number(r.ts) : now;
    // tolerate millisecond timestamps
    if (ts > 1e12) ts = Math.floor(ts / 1000);

    if (!isValidWell(well_id)) {
      return c.json({ error: `unknown well_id: ${well_id}` }, 400);
    }
    if (!Number.isFinite(power_w)) {
      return c.json({ error: `invalid power_w for ${well_id}` }, 400);
    }
    if (!Number.isFinite(ts)) {
      return c.json({ error: `invalid ts for ${well_id}` }, 400);
    }
    rows.push({ well_id, ts: Math.floor(ts), power_w });
  }

  const count = await insertReadings(c.env.DB, rows);
  return c.json({ ok: true, inserted: count });
});

// --- Wells list (public) ----------------------------------------------------
app.get("/api/wells", (c) => c.json({ wells: WELLS }));

// --- Health check (public) --------------------------------------------------
// Confirms the Worker is reachable and D1 is responding.
app.get("/api/health", async (c) => {
  let db = false;
  try {
    await c.env.DB.prepare("SELECT 1").first();
    db = true;
  } catch {
    db = false;
  }
  const status = db ? 200 : 503;
  return c.json({ ok: db, db, time: Math.floor(Date.now() / 1000) }, status);
});

// --- Readings (public) ------------------------------------------------------
// /api/readings?from=<sec>&to=<sec>&well=all|upper_well&bucket=<sec>
app.get("/api/readings", async (c) => {
  const now = Math.floor(Date.now() / 1000);
  const from = Number(c.req.query("from")) || now - 24 * 3600;
  const to = Number(c.req.query("to")) || now;
  const wellParam = c.req.query("well") || "all";

  if (to <= from) return c.json({ error: "to must be after from" }, 400);

  // Auto-pick a bucket size targeting ~300 points unless explicitly given.
  const explicit = Number(c.req.query("bucket"));
  const span = to - from;
  const bucketSec =
    explicit && explicit > 0 ? explicit : pickBucket(span);

  let wellIds: string[];
  if (wellParam === "all") {
    wellIds = WELLS.map((w) => w.id);
  } else if (isValidWell(wellParam)) {
    wellIds = [wellParam];
  } else {
    return c.json({ error: `unknown well: ${wellParam}` }, 400);
  }

  const series = await getSeries(c.env.DB, { from, to, bucketSec, wellIds });
  return c.json({ from, to, bucketSec, series });
});

function pickBucket(spanSec: number): number {
  const target = 300; // ~300 data points
  const ideal = spanSec / target;
  const steps = [
    60, 300, 900, 1800, 3600, 7200, 21600, 43200, 86400, 604800,
  ];
  for (const s of steps) if (s >= ideal) return s;
  return steps[steps.length - 1];
}

// --- Static assets / SPA fallback ------------------------------------------
app.get("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
