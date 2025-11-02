import { readFile } from "fs/promises";
import path from "path";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import pino from "pino";
import { fetch, type Response } from "undici";
import {
  simPayloadSchema,
  type SimPayload,
  type TelemetryEvent
} from "@thermobus/common";

const logger = pino({ level: process.env.LOG_LEVEL ?? "info" });
const API_URL = process.env.API_URL ?? "http://localhost:3000";
const SIM_FILE = process.env.SIM_FILE ?? "930p10.json";
const CADENCE_OVERRIDE = parseInteger(process.env.SIM_CADENCE_MINUTES);
const LOOP_OVERRIDE = parseBoolean(process.env.SIM_LOOP);
const SHOULD_LOOP_DEFAULT = true;

async function main() {
  const payload = await loadPayload();
  const cadenceMinutes = CADENCE_OVERRIDE ?? payload.cadence_minutes ?? 10;
  if (cadenceMinutes <= 0) {
    throw new Error(`cadence_minutes must be positive: ${cadenceMinutes}`);
  }
  const cadenceMs = cadenceMinutes * 60 * 1000;
  const loop = LOOP_OVERRIDE ?? payload.loop ?? SHOULD_LOOP_DEFAULT;

  logger.info({ file: SIM_FILE, cadenceMinutes, loop, api: API_URL }, "Simulator booted");

  let index = 0;
  let cycle = 0;
  while (true) {
    const reading = payload.sequence[index];
    const event: TelemetryEvent = {
      ts: new Date().toISOString(),
      device_id: payload.device_id,
      bus_id: payload.bus_id,
      route_id: payload.route_id,
      loc: { type: "Point", coordinates: [reading.lon, reading.lat] },
      speed_kmh: reading.speed_kmh,
      heading: reading.heading,
      temp_c: reading.temp_c,
      rh_pct: reading.rh_pct
    };

    try {
      const response = await postEvent(event);
      logger.info(
        {
          cycle,
          index,
          status: response.status,
          ts: event.ts
        },
        "Telemetry sent"
      );
    } catch (err) {
      logger.error({ err, index, cycle }, "Failed to send telemetry");
    }

    index += 1;
    if (index >= payload.sequence.length) {
      cycle += 1;
      if (!loop) {
        logger.info({ cycles: cycle }, "Sequence completed; exiting");
        break;
      }
      index = 0;
    }

    await delay(cadenceMs);
  }
}

async function loadPayload(): Promise<SimPayload> {
  const filePath = path.resolve(__dirname, "../payloads", SIM_FILE);
  const raw = await readFile(filePath, "utf8");
  const data = JSON.parse(raw);
  const ajv = new Ajv({ coerceTypes: true, allErrors: true });
  addFormats(ajv);
  const validate = ajv.compile<SimPayload>(simPayloadSchema);
  if (!validate(data)) {
    logger.error({ errors: validate.errors }, "Invalid simulator payload");
    throw new Error(`Invalid simulator payload: ${SIM_FILE}`);
  }
  return data;
}

async function postEvent(event: TelemetryEvent) {
  const response = await fetch(`${API_URL}/ingest`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify([event])
  });
  if (!response.ok) {
    const body = await safeReadBody(response);
    throw new Error(`Failed to ingest telemetry (${response.status}): ${body}`);
  }
  return response;
}

async function safeReadBody(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "<no-body>";
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseInteger(value: string | undefined): number | undefined {
  if (value === undefined || value === "") {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed)) {
    throw new Error(`Invalid integer: ${value}`);
  }
  return parsed;
}

function parseBoolean(value: string | undefined): boolean | undefined {
  if (value === undefined || value === "") {
    return undefined;
  }
  return value.toLowerCase() === "true";
}

process.on("SIGINT", () => {
  logger.info("Received SIGINT, exiting");
  process.exit(0);
});

process.on("SIGTERM", () => {
  logger.info("Received SIGTERM, exiting");
  process.exit(0);
});

main().catch((err) => {
  logger.error({ err }, "Simulator crashed");
  process.exit(1);
});
