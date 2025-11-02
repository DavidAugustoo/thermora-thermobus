import { access, readFile } from "fs/promises";
import path from "path";
import type { FastifyBaseLogger } from "fastify";
import {
  type SimPayload,
  type TelemetryEvent
} from "@thermobus/common";
import { insertMeasurements, type Pool } from "@thermobus/db";
import { enrichTelemetry } from "./telemetry";

export interface TelemetrySimulationOptions {
  payloadFile: string;
  cadenceMinutes?: number;
  loop?: boolean;
}

interface TelemetryReading {
  lon: number;
  lat: number;
  temp_c: number;
  rh_pct?: number;
  speed_kmh?: number;
  heading?: number;
}

export class TelemetrySimulator {
  private readonly cadenceMinutes: number;
  private readonly loop: boolean;
  private readonly payload: SimPayload;
  private index = 0;
  private cycle = 0;
  private finished = false;
  private busy = false;

  private constructor(
    private readonly pool: Pool,
    private readonly logger: FastifyBaseLogger,
    payload: SimPayload,
    cadenceMinutes: number,
    loop: boolean
  ) {
    this.payload = payload;
    this.cadenceMinutes = cadenceMinutes;
    this.loop = loop;
  }

  static async create(
    pool: Pool,
    logger: FastifyBaseLogger,
    options: TelemetrySimulationOptions
  ): Promise<TelemetrySimulator> {
    const payload = await loadPayload(options.payloadFile, logger);
    const cadence = options.cadenceMinutes ?? payload.cadence_minutes;
    if (!Number.isFinite(cadence) || cadence <= 0) {
      throw new Error(`Invalid simulator cadence: ${cadence}`);
    }
    const loop = options.loop ?? payload.loop ?? true;
    return new TelemetrySimulator(pool, logger, payload, cadence, loop);
  }

  get cronExpression(): string {
    const minutes = Math.max(Math.round(this.cadenceMinutes), 1);
    return `*/${minutes} * * * *`;
  }

  get metadata() {
    return {
      route_id: this.payload.route_id,
      device_id: this.payload.device_id,
      bus_id: this.payload.bus_id,
      cadence_minutes: this.cadenceMinutes
    };
  }

  async runOnce(): Promise<boolean> {
    if (this.finished || this.busy) {
      return !this.finished;
    }
    this.busy = true;
    try {
      const reading = this.payload.sequence[this.index];
      await this.store(reading);
      this.advance();
    } catch (err) {
      this.logger.error({ err }, "Telemetry simulator failed to ingest reading");
    } finally {
      this.busy = false;
    }
    return !this.finished;
  }

  private async store(reading: TelemetryReading): Promise<void> {
    const event: TelemetryEvent = {
      ts: new Date().toISOString(),
      device_id: this.payload.device_id,
      bus_id: this.payload.bus_id,
      route_id: this.payload.route_id,
      loc: { type: "Point", coordinates: [reading.lon, reading.lat] },
      temp_c: reading.temp_c,
      rh_pct: reading.rh_pct,
      speed_kmh: reading.speed_kmh,
      heading: reading.heading
    };
    const enriched = enrichTelemetry(event);
    await insertMeasurements(this.pool, [enriched]);
    this.logger.debug(
      {
        route: event.route_id,
        device: event.device_id,
        index: this.index,
        cycle: this.cycle
      },
      "Simulated telemetry ingested"
    );
  }

  private advance(): void {
    this.index += 1;
    if (this.index < this.payload.sequence.length) {
      return;
    }
    this.index = 0;
    this.cycle += 1;
    if (!this.loop) {
      this.finished = true;
      this.logger.info(
        {
          route: this.payload.route_id,
          cycles: this.cycle
        },
        "Telemetry simulator finished sequence"
      );
    }
  }
}

async function loadPayload(filename: string, logger: FastifyBaseLogger): Promise<SimPayload> {
  const baseDir = await resolvePayloadDir(logger);
  const resolved = path.resolve(baseDir, filename);
  const raw = await readFile(resolved, "utf8");
  try {
    const data = JSON.parse(raw) as SimPayload;
    if (!Array.isArray(data.sequence) || data.sequence.length === 0) {
      throw new Error("sequence must contain at least one reading");
    }
    return data;
  } catch (err) {
    logger.error({ err, file: resolved }, "Failed to load simulator payload");
    throw err;
  }
}

async function resolvePayloadDir(logger: FastifyBaseLogger): Promise<string> {
  const candidates: string[] = [];
  if (process.env.SIMULATOR_PAYLOAD_DIR) {
    candidates.push(path.resolve(process.cwd(), process.env.SIMULATOR_PAYLOAD_DIR));
  }
  candidates.push(path.resolve(process.cwd(), "packages/sim/payloads"));
  candidates.push(path.resolve(__dirname, "../../../packages/sim/payloads"));
  candidates.push(path.resolve(__dirname, "../../../../packages/sim/payloads"));

  for (const dir of candidates) {
    try {
      await access(dir);
      return dir;
    } catch {
      continue;
    }
  }

  const fallback = candidates[candidates.length - 1];
  logger.warn({ fallback, candidates }, "Falling back to last payload directory candidate");
  return fallback;
}
