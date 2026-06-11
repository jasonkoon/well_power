# Well Power Monitor

A Cloudflare Worker + D1 app that ingests well-pump power readings from Home
Assistant and shows a public graph (per-well or combined) with a date-range
selector. Built for sharing pump usage with neighbors.

## Architecture

```
Home Assistant ──POST /api/ingest (Bearer token)──▶ Worker ──▶ D1 (readings)
Neighbors ──────GET / (public page)──────────────▶ Worker ──▶ D1 (bucketed read)
```

- **Worker** ([Hono](https://hono.dev)) — routing + API, in `src/`
- **D1** — single `readings` table (`well_id`, `ts`, `power_w`)
- **Static page** — `public/index.html`, Chart.js via CDN
- Wells configured in `src/wells.ts` (rename display names here)

### Endpoints
| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| POST | `/api/ingest` | `Bearer INGEST_TOKEN` | Push readings (batch) |
| GET | `/api/health` | public | Liveness + D1 check (200 ok / 503) |
| GET | `/api/wells` | public | List wells + display names |
| GET | `/api/readings?from=&to=&well=&bucket=` | public | Bucketed series + kWh |
| GET | `/` | public | Graph page |

`from`/`to` are unix **seconds**. `well` is `all` or a well id. `bucket`
(seconds) is optional — auto-selected for ~300 points if omitted.

Ingest payload:
```json
{ "readings": [
  { "well_id": "upper_well", "power_w": 742.5 },
  { "well_id": "lower_well", "power_w": 0 }
] }
```
`ts` is optional (defaults to server time; accepts seconds or millis).

## Setup

```bash
pnpm install

# 1. Create the D1 database, then paste the returned id into wrangler.toml
pnpm wrangler d1 create well_power

# 2. Create tables (local + remote)
pnpm run db:init:local
pnpm run db:init:remote

# 3. Set the ingest token (production secret)
pnpm wrangler secret put INGEST_TOKEN

# 4. Local dev
cp .dev.vars.example .dev.vars      # set a local INGEST_TOKEN
pnpm run db:seed:local               # optional synthetic data
pnpm dev

# 5. Deploy (also provisions the wells.kraqtronics.com custom domain + TLS)
pnpm run deploy
```

## Custom domain

The app is served at **https://wells.kraqtronics.com**, configured via the
`routes` block in `wrangler.toml`. Because `kraqtronics.com` is managed in
Cloudflare, `pnpm run deploy` automatically creates the DNS record and
provisions the TLS certificate — no manual DNS entry required. The first
deploy may take a minute or two for the cert to go active.

## Home Assistant

See [`ha/configuration.yaml`](ha/configuration.yaml). It:
1. Sums the two phases of each well into a template sensor.
2. Defines a `rest_command` that POSTs both wells to `/api/ingest`.
3. Runs an automation every minute to push.

Put your token in HA `secrets.yaml`:
```yaml
well_power_token_header: "Bearer your-token-here"
```

## Renaming / adding wells
Edit `src/wells.ts`. The `id` is the stable key sent from HA and stored in D1;
`name` and `color` are display-only and safe to change anytime.

## Data notes
- We store **power in watts (W)**; HA pushes the **1-minute mean** power per
  well once per minute (a `statistics` sensor averages each combined sensor).
  kWh is integrated server-side over the selected range, so any custom date
  range works (unlike HA's today/week/month counters that reset).
- A unique index on `(well_id, ts)` makes ingest idempotent per second.
