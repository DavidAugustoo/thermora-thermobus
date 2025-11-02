import { readFile, readdir } from "fs/promises";
import path from "path";
import { Pool, PoolClient, PoolConfig, QueryResult } from "pg";
import type { AggregatedMetric, TelemetryEvent } from "@thermobus/common";

const DEFAULT_SQL_DIR = path.resolve(__dirname, "../sql");
const PARAMS_PER_MEASUREMENT = 12;

type AggRow = {
  bucket: Date | string;
  neighborhood_id: number | string;
  route_id: string;
  n: number | string;
  temp_p50: number | string | null;
  heatindex_p95: number | string | null;
};

export interface CreatePoolOptions {
  connectionString?: string;
  poolConfig?: PoolConfig;
}

export function createPool(options: CreatePoolOptions = {}): Pool {
  const { connectionString = process.env.DATABASE_URL, poolConfig = {} } = options;
  if (!connectionString) {
    throw new Error("DATABASE_URL is required to create a pool");
  }
  return new Pool({ connectionString, ...poolConfig });
}

export async function withClient<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

export async function runMigrations(pool: Pool, directory: string = DEFAULT_SQL_DIR): Promise<void> {
  const entries = await readdir(directory);
  const files = entries.filter((name) => name.endsWith(".sql")).sort();
  for (const file of files) {
    const fullPath = path.join(directory, file);
    const sql = await readFile(fullPath, "utf8");
    if (!sql.trim()) {
      continue;
    }
    await pool.query(sql);
  }
}

export async function insertMeasurements(pool: Pool, events: TelemetryEvent[]): Promise<void> {
  if (events.length === 0) {
    return;
  }
  const columns = [
    "ts",
    "device_id",
    "bus_id",
    "route_id",
    "loc",
    "speed_kmh",
    "heading",
    "temp_c",
    "rh_pct",
    "heat_index_c",
    "dew_point_c"
  ];
  const values: unknown[] = [];
  const rows: string[] = [];
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    const [lon, lat] = event.loc.coordinates;
    const base = i * PARAMS_PER_MEASUREMENT + 1;
    rows.push(
      `($${base}, $${base + 1}, $${base + 2}, $${base + 3}, ST_SetSRID(ST_MakePoint($${base + 4}, $${base + 5}), 4326), $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11})`
    );
    values.push(
      event.ts,
      event.device_id,
      event.bus_id,
      event.route_id,
      lon,
      lat,
      event.speed_kmh ?? null,
      event.heading ?? null,
      event.temp_c,
      event.rh_pct ?? null,
      event.heat_index_c ?? null,
      event.dew_point_c ?? null
    );
  }
  const text = `INSERT INTO measurement (${columns.join(", ")}) VALUES ${rows.join(", ")}`;
  await pool.query(text, values);
}

export async function refreshAggNb15m(pool: Pool): Promise<void> {
  try {
    await pool.query("REFRESH MATERIALIZED VIEW CONCURRENTLY agg_nb_15m");
  } catch (err) {
    if (isInitialRefreshError(err)) {
      // First refresh needs a non-concurrent run to populate the view.
      await pool.query("REFRESH MATERIALIZED VIEW agg_nb_15m");
      return;
    }
    throw err;
  }
}

export interface MetricsFilter {
  neighborhood_id?: number;
  route_id?: string;
  from?: string;
  to?: string;
}

export async function selectAggNb15m(pool: Pool, filter: MetricsFilter = {}): Promise<AggregatedMetric[]> {
  const clauses: string[] = [];
  const values: unknown[] = [];
  if (filter.neighborhood_id !== undefined) {
    values.push(filter.neighborhood_id);
    clauses.push(`neighborhood_id = $${values.length}`);
  }
  if (filter.route_id) {
    values.push(filter.route_id);
    clauses.push(`route_id = $${values.length}`);
  }
  if (filter.from) {
    values.push(filter.from);
    clauses.push(`bucket >= $${values.length}`);
  }
  if (filter.to) {
    values.push(filter.to);
    clauses.push(`bucket <= $${values.length}`);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const text = `SELECT bucket, neighborhood_id, route_id, n, temp_p50, heatindex_p95 FROM agg_nb_15m ${where} ORDER BY bucket ASC`;
  const result: QueryResult<AggRow> = await pool.query<AggRow>(text, values);
  return result.rows.map((row) => ({
    bucket: formatBucket(row.bucket),
    neighborhood_id: normalizeNumber(row.neighborhood_id),
    route_id: row.route_id,
    n: normalizeNumber(row.n),
    temp_p50: row.temp_p50 === null ? null : normalizeFloat(row.temp_p50),
    heatindex_p95: row.heatindex_p95 === null ? null : normalizeFloat(row.heatindex_p95)
  }));
}

function formatBucket(value: Date | string): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  const date = new Date(value);
  if (!Number.isNaN(date.getTime())) {
    return date.toISOString();
  }
  return value;
}

function normalizeNumber(value: number | string): number {
  if (typeof value === "number") {
    return value;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isNaN(parsed)) {
    return parsed;
  }
  throw new Error("Invalid numeric value from database");
}

function normalizeFloat(value: number | string): number {
  if (typeof value === "number") {
    return value;
  }
  const parsed = Number.parseFloat(value);
  if (!Number.isNaN(parsed)) {
    return parsed;
  }
  throw new Error("Invalid float value from database");
}

export type { Pool };

function isInitialRefreshError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }
  const maybePgError = err as { code?: string; message?: string };
  if (maybePgError.code !== "0A000") {
    return false;
  }
  return maybePgError.message?.includes("CONCURRENTLY cannot be used") ?? false;
}
