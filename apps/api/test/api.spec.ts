import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { GenericContainer, StartedTestContainer } from "testcontainers";
import supertest from "supertest";
import { createServer } from "../src/server";
import { Pool } from "pg";
import type { FastifyInstance } from "fastify";
import { AddressInfo } from "net";

const IMAGE = "postgis/postgis:16-3.4";
let container: StartedTestContainer;
let pool: Pool;
let server: FastifyInstance;
let request: supertest.SuperTest<supertest.Test>;

beforeAll(async () => {
  container = await new GenericContainer(IMAGE)
    .withEnvironment({
      POSTGRES_DB: "clima",
      POSTGRES_USER: "postgres",
      POSTGRES_PASSWORD: "postgres"
    })
    .withExposedPorts(5432)
    .start();

  const port = container.getMappedPort(5432);
  const host = container.getHost();
  const connectionString = `postgresql://postgres:postgres@${host}:${port}/clima`;

  pool = new Pool({ connectionString });
  server = await createServer({
    pool,
    enableCron: false,
    runMigrationsOnStart: true,
    logger: false,
    telemetrySimulation: { enabled: false }
  });
  await server.listen({ port: 0, host: "127.0.0.1" });
  const address = server.server.address() as AddressInfo;
  request = supertest(`http://127.0.0.1:${address.port}`);
}, 120000);

afterEach(async () => {
  await pool.query("TRUNCATE measurement RESTART IDENTITY;");
  await pool.query("REFRESH MATERIALIZED VIEW agg_nb_15m;");
});

afterAll(async () => {
  await server.close();
  await pool.end();
  await container.stop();
});

describe("API", () => {
  it("returns health", async () => {
    const res = await request.get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it("ingests telemetry", async () => {
    const payload = [{
      ts: "2024-05-01T10:00:00.000Z",
      device_id: "test-device",
      bus_id: "test-bus",
      route_id: "930P-10",
      loc: { type: "Point", coordinates: [-46.6535, -23.5567] },
      temp_c: 30.5,
      rh_pct: 58,
      speed_kmh: 20,
      heading: 300
    }];

    const res = await request
      .post("/ingest")
      .send(payload)
      .set("content-type", "application/json");

    expect(res.status).toBe(202);
    const { rows } = await pool.query("SELECT route_id, device_id FROM measurement");
    expect(rows).toHaveLength(1);
    expect(rows[0].route_id).toBe("930P-10");
    expect(rows[0].device_id).toBe("test-device");
  });

  it("refreshes materialized view", async () => {
    const payload = [{
      ts: "2024-05-01T11:00:00.000Z",
      device_id: "test-device",
      bus_id: "test-bus",
      route_id: "930P-10",
      loc: { type: "Point", coordinates: [-46.6535, -23.5567] },
      temp_c: 31.2,
      rh_pct: 59,
      speed_kmh: 22,
      heading: 300
    }];

    await request
      .post("/ingest")
      .send(payload)
      .set("content-type", "application/json");

    const refresh = await request.post("/admin/refresh");
    expect(refresh.status).toBe(202);

    const { rows } = await pool.query("SELECT * FROM agg_nb_15m");
    expect(rows.length).toBeGreaterThan(0);
  });

  it("runs telemetry simulator cycle when enabled", async () => {
    const simServer = await createServer({
      pool,
      enableCron: false,
      runMigrationsOnStart: false,
      logger: false,
      telemetrySimulation: {
        enabled: true,
        options: {
          payloadFile: "930p10.json",
          loop: false,
          cadenceMinutes: 1
        }
      }
    });

    const simulator = simServer.telemetrySimulator;
    expect(simulator).toBeDefined();
    let shouldContinue = true;
    let ticks = 0;
    while (shouldContinue && ticks < 10) {
      shouldContinue = await simulator!.runOnce();
      ticks += 1;
    }
    await simServer.close();

    const { rows } = await pool.query("SELECT COUNT(*)::int AS n FROM measurement");
    expect(rows[0].n).toBeGreaterThan(0);
  });
});
