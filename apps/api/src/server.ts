import Fastify, { FastifyInstance, type FastifyServerOptions } from "fastify";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import cron, { type ScheduledTask } from "node-cron";
import { telemetryEventsSchema, type TelemetryEvent } from "@thermobus/common";
import {
  createPool,
  insertMeasurements,
  refreshAggNb15m,
  runMigrations,
  selectAggNb15m,
  type MetricsFilter,
  type Pool
} from "@thermobus/db";
import { TelemetrySimulator, type TelemetrySimulationOptions } from "./simulator";
import { enrichTelemetry } from "./telemetry";

declare module "fastify" {
  interface FastifyInstance {
    telemetrySimulator?: TelemetrySimulator;
  }
}

const DEFAULT_PORT = Number(process.env.PORT ?? 3000);
const DEFAULT_HOST = process.env.HOST ?? "0.0.0.0";

export interface ServerOptions {
  logger?: FastifyServerOptions["logger"];
  pool?: Pool;
  enableCron?: boolean;
  runMigrationsOnStart?: boolean;
  telemetrySimulation?: {
    enabled?: boolean;
    options?: Partial<TelemetrySimulationOptions>;
  };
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
    runMigrationsOnStart = true,
    telemetrySimulation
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

  const simulationConfig = resolveSimulationConfig(telemetrySimulation);
  let simulatorJob: ScheduledTask | undefined;
  if (simulationConfig.enabled) {
    try {
      const simulator = await TelemetrySimulator.create(pool, app.log, {
        payloadFile: simulationConfig.options.payloadFile,
        cadenceMinutes: simulationConfig.options.cadenceMinutes,
        loop: simulationConfig.options.loop
      });
      app.decorate("telemetrySimulator", simulator);
      const expression = simulator.cronExpression;
      simulatorJob = cron.schedule(expression, async () => {
        const shouldContinue = await simulator.runOnce();
        if (!shouldContinue) {
          simulatorJob?.stop();
        }
      });
      // Kick off immediately so we don't wait for the first cron tick.
      await simulator.runOnce();
      app.log.info(
        {
          ...simulator.metadata,
          cron: expression
        },
        "Telemetry simulator cron enabled"
      );
    } catch (err) {
      app.log.error({ err }, "Failed to initialise telemetry simulator");
    }
  } else {
    app.log.info(
      { hint: "Set SIMULATOR_CRON_ENABLED=true to enable" },
      "Telemetry simulator disabled"
    );
  }

  app.addHook("onClose", async () => {
    refreshJob?.stop();
    simulatorJob?.stop();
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

function toIsoOrNull(value: string): string | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString();
}

function resolveSimulationConfig(
  simulation?: ServerOptions["telemetrySimulation"]
): { enabled: boolean; options: TelemetrySimulationOptions } {
  const enabledEnv = parseBoolean(process.env.SIMULATOR_CRON_ENABLED);
  const payloadEnv = process.env.SIMULATOR_PAYLOAD ?? "930p10.json";
  const cadenceEnv = parseInteger(process.env.SIMULATOR_CADENCE_MINUTES);
  const loopEnv = parseBoolean(process.env.SIMULATOR_LOOP);
  const enabled = simulation?.enabled ?? enabledEnv ?? false;
  return {
    enabled,
    options: {
      payloadFile: simulation?.options?.payloadFile ?? payloadEnv,
      cadenceMinutes: simulation?.options?.cadenceMinutes ?? cadenceEnv,
      loop: simulation?.options?.loop ?? loopEnv
    }
  };
}

function parseInteger(value: string | undefined): number | undefined {
  if (value === undefined || value === "") {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function parseBoolean(value: string | undefined): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  if (["true", "1", "yes", "y", "on"].includes(normalized)) {
    return true;
  }
  if (["false", "0", "no", "n", "off"].includes(normalized)) {
    return false;
  }
  return undefined;
}
