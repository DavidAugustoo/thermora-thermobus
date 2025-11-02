# Thermora ThermoBus

Backend-only monorepo that simulates São Paulo bus IoT devices streaming weather and location data into a Fastify API backed by PostgreSQL + PostGIS. Two routes (`930P-10` and `6500-10`) replay deterministic JSON payloads; the API persists measurements, derives heat index/dew point when missing, and exposes a materialized view with 15-minute neighborhood aggregates.

## Stack
- Node.js 20, TypeScript, pnpm workspaces
- Fastify + Ajv + Pino
- PostgreSQL 16 + PostGIS, raw SQL migrations
- node-cron for scheduled MV refresh
- Vitest + Supertest + Testcontainers

## Local Development
1. Install dependencies
   ```bash
   pnpm install
   ```
2. Build packages (API depends on common/db outputs)
   ```bash
   pnpm --filter @thermobus/common build
   pnpm --filter @thermobus/db build
   pnpm --filter @thermobus/api build
   ```
3. Start the API (expects `DATABASE_URL`)
   ```bash
   DATABASE_URL=postgresql://postgres:postgres@localhost:5432/clima pnpm --filter @thermobus/api dev
   ```

## Docker Compose Quickstart
```bash
docker compose up -d
curl http://localhost:3000/health
```
Services:
- `db`: `postgis/postgis:16-3.4`, auto-runs migrations from `packages/db/sql`
- `api`: builds `apps/api` image and listens on `:3000`

## Simulator
The simulator replays static payloads without randomness.

```bash
# default route 930P-10
API_URL=http://localhost:3000 pnpm --filter @thermobus/sim start

# switch to Santo Amaro corridor
API_URL=http://localhost:3000 SIM_FILE=6500.json pnpm --filter @thermobus/sim start

# override cadence (minutes) or disable looping
SIM_CADENCE_MINUTES=5 SIM_LOOP=false pnpm --filter @thermobus/sim start
```

Payloads live under `packages/sim/payloads/` and define every reading (longitude, latitude, temperature, humidity, optional speed/heading). GeoJSON coordinates follow RFC 7946 `[lon, lat]` in WGS-84.

### Built-in telemetry cron
The API can replay a payload on its own. Enable it by exporting:

```bash
SIMULATOR_CRON_ENABLED=true \\
SIMULATOR_PAYLOAD=930p10.json \\
SIMULATOR_CADENCE_MINUTES=5 \\
pnpm --filter @thermobus/api dev
```

Defaults:
- `SIMULATOR_PAYLOAD` — payload to replay (default `930p10.json`)
- `SIMULATOR_CADENCE_MINUTES` — minutes between readings (falls back to payload cadence)
- `SIMULATOR_LOOP` — `true` keeps looping when the sequence ends
- `SIMULATOR_PAYLOAD_DIR` — override base directory for payloads if needed

Each tick writes directly into PostGIS before the aggregation cron refreshes `agg_nb_15m`.

## API Surface
- `POST /ingest` — accepts an array of telemetry events, enriches missing `heat_index_c` / `dew_point_c`, bulk inserts into `measurement`
- `GET /metrics/nb-15m` — reads the `agg_nb_15m` materialized view (filtered by `neighborhood_id`, `route_id`, `from`, `to`)
- `POST /admin/refresh` — runs `REFRESH MATERIALIZED VIEW CONCURRENTLY agg_nb_15m`
- `GET /health` — `{ "ok": true }`

Example metrics query:
```bash
curl "http://localhost:3000/metrics/nb-15m?route_id=930P-10&from=2024-05-01T00:00:00Z"
```

## Testing
Vitest + Supertest + Testcontainers spin up a disposable PostGIS instance.
```bash
pnpm --filter @thermobus/api test
```

## Environment Variables
- `DATABASE_URL` (API) — required connection string (`postgresql://user:pass@host:port/db`)
- `PORT` (API) — defaults to `3000`
- `API_URL` (sim) — target ingest endpoint (default `http://localhost:3000`)
- `SIM_FILE` (sim) — payload filename (`930p10.json` or `6500.json`)
- `SIM_CADENCE_MINUTES` (sim) — override payload cadence (default from file)
- `SIM_LOOP` (sim) — set to `false` to stop after one sequence
- `LOG_LEVEL` — shared logger level for API & simulator
- `SIMULATOR_CRON_ENABLED` (api) — enable the built-in telemetry cron (default `false`)
- `SIMULATOR_PAYLOAD` (api) — payload file to replay when the cron is enabled
- `SIMULATOR_CADENCE_MINUTES` (api) — override cadence in minutes for the cron
- `SIMULATOR_LOOP` (api) — set to `false` to run the cron once
- `SIMULATOR_PAYLOAD_DIR` (api) — optional base path for payload files

## PostGIS Notes
- Measurements store geometry using `ST_SetSRID(ST_MakePoint(lon, lat), 4326)`
- Aggregation view joins points against seeded neighborhood polygons and buckets timestamps into 15-minute windows.

## Refresh Schedule
`node-cron` refreshes `agg_nb_15m` every 5 minutes; manual refresh via `POST /admin/refresh` is also available.
