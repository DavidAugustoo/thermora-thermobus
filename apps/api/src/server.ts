import Fastify, { FastifyInstance, type FastifyServerOptions } from "fastify";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import cron, { type ScheduledTask } from "node-cron";
import {
  telemetryEventsSchema,
  computeHeatIndexC,
  computeDewPointC,
  type TelemetryEvent
} from "@thermobus/common";
import {
  createPool,
  insertMeasurements,
  refreshAggNb15m,
  runMigrations,
  selectAggNb15m,
  type MetricsFilter,
  type Pool
} from "@thermobus/db";

const DEFAULT_PORT = Number(process.env.PORT ?? 3000);
const DEFAULT_HOST = process.env.HOST ?? "0.0.0.0";

export interface ServerOptions {
  logger?: FastifyServerOptions["logger"];
  pool?: Pool;
  enableCron?: boolean;
  runMigrationsOnStart?: boolean;
}

export interface StartOptions {
  port?: number;
  host?: string;
}

export async function createServer(options: ServerOptions = {}): Promise<FastifyInstance> {
  const {
    logger: providedLogger,
    pool: providedPool,
    enableCron = true,
    runMigrationsOnStart = true
  } = options;

  const app = Fastify({ logger: providedLogger ?? true });
  if (!providedLogger && process.env.LOG_LEVEL) {
    app.log.level = process.env.LOG_LEVEL;
  }

  const pool = providedPool ?? createPool();
  const shouldClosePool = !providedPool;

  const ajv = new Ajv({
    removeAdditional: true,
    coerceTypes: true,
    allErrors: true
  });
  addFormats(ajv);
  app.setValidatorCompiler(({ schema }) => ajv.compile(schema));

  if (runMigrationsOnStart) {
    await runMigrations(pool);
    await refreshAggNb15m(pool).catch((err) => {
      app.log.warn({ err }, "Failed to refresh view on startup");
    });
  }

  app.get("/health", async () => ({ ok: true }));

  app.post<{ Body: TelemetryEvent[] }>(
    "/ingest",
    {
      schema: {
        body: telemetryEventsSchema,
        response: {
          202: {
            type: "object",
            properties: {
              ingested: { type: "integer" }
            },
            required: ["ingested"],
            additionalProperties: false
          }
        }
      }
    },
    async (request, reply) => {
      const enriched = request.body.map(enrichTelemetry);
      await insertMeasurements(pool, enriched);
      return reply.code(202).send({ ingested: enriched.length });
    }
  );

  app.get<{ Querystring: MetricsFilter & { from?: string; to?: string } }>(
    "/metrics/nb-15m",
    {
      schema: {
        querystring: {
          type: "object",
          properties: {
            neighborhood_id: { type: "integer" },
            route_id: { type: "string" },
            from: { type: "string", format: "date-time" },
            to: { type: "string", format: "date-time" }
          },
          additionalProperties: false
        },
        response: {
          200: {
            type: "array",
            items: {
              type: "object",
              properties: {
                bucket: { type: "string" },
                neighborhood_id: { type: "integer" },
                route_id: { type: "string" },
                n: { type: "integer" },
                temp_p50: { type: ["number", "null"] },
                heatindex_p95: { type: ["number", "null"] }
              },
              required: [
                "bucket",
                "neighborhood_id",
                "route_id",
                "n",
                "temp_p50",
                "heatindex_p95"
              ],
              additionalProperties: false
            }
          }
        }
      }
    },
    async (request, reply) => {
      const { neighborhood_id, route_id, from, to } = request.query;
      const filter: MetricsFilter = {};
      if (typeof neighborhood_id === "number") {
        filter.neighborhood_id = neighborhood_id;
      }
      if (route_id) {
        filter.route_id = route_id;
      }
      if (from) {
        const parsedFrom = toIsoOrNull(from);
        if (!parsedFrom) {
          return reply.status(400).send({ error: "Invalid 'from' date" });
        }
        filter.from = parsedFrom;
      }
      if (to) {
        const parsedTo = toIsoOrNull(to);
        if (!parsedTo) {
          return reply.status(400).send({ error: "Invalid 'to' date" });
        }
        filter.to = parsedTo;
      }
      if (filter.from && filter.to) {
        if (new Date(filter.from) > new Date(filter.to)) {
          return reply.status(400).send({ error: "'from' must be before 'to'" });
        }
      }
      const rows = await selectAggNb15m(pool, filter);
      return reply.send(rows);
    }
  );

  app.post(
    "/admin/refresh",
    {
      schema: {
        response: {
          202: {
            type: "object",
            properties: { refreshed: { type: "boolean" } },
            required: ["refreshed"],
            additionalProperties: false
          }
        }
      }
    },
    async (_, reply) => {
      await refreshAggNb15m(pool);
      return reply.code(202).send({ refreshed: true });
    }
  );

  let refreshJob: ScheduledTask | undefined;
  if (enableCron) {
    refreshJob = cron.schedule("*/5 * * * *", async () => {
      try {
        await refreshAggNb15m(pool);
        app.log.debug("Materialized view refreshed by scheduler");
      } catch (err) {
        app.log.error({ err }, "Scheduled refresh failed");
      }
    });
  }

  app.addHook("onClose", async () => {
    refreshJob?.stop();
    if (shouldClosePool) {
      await pool.end();
    }
  });

  return app;
}

export async function startServer(server: FastifyInstance, options: StartOptions = {}): Promise<void> {
  const port = options.port ?? DEFAULT_PORT;
  const host = options.host ?? DEFAULT_HOST;
  await server.listen({ port, host });
}

function enrichTelemetry(event: TelemetryEvent): TelemetryEvent {
  const rh = typeof event.rh_pct === "number" ? event.rh_pct : undefined;
  const heatIndex = event.heat_index_c ?? computeHeatIndexC(event.temp_c, rh);
  const dewPoint = event.dew_point_c ?? computeDewPointC(event.temp_c, rh);
  return {
    ...event,
    heat_index_c: heatIndex ?? event.heat_index_c,
    dew_point_c: dewPoint ?? event.dew_point_c
  };
}
function toIsoOrNull(value: string): string | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString();
}
