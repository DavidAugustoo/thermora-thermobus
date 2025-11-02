export type GeoJsonPoint = {
  type: "Point";
  coordinates: [number, number];
};

export interface TelemetryEvent {
  ts: string;
  device_id: string;
  bus_id: string;
  route_id: string;
  loc: GeoJsonPoint;
  speed_kmh?: number;
  heading?: number;
  temp_c: number;
  rh_pct?: number;
  heat_index_c?: number;
  dew_point_c?: number;
}

export const telemetryEventSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "ts",
    "device_id",
    "bus_id",
    "route_id",
    "loc",
    "temp_c"
  ],
  properties: {
    ts: { type: "string", format: "date-time" },
    device_id: { type: "string" },
    bus_id: { type: "string" },
    route_id: { type: "string" },
    loc: {
      type: "object",
      additionalProperties: false,
      required: ["type", "coordinates"],
      properties: {
        type: { const: "Point" },
        coordinates: {
          type: "array",
          items: [{ type: "number" }, { type: "number" }],
          minItems: 2,
          maxItems: 2
        }
      }
    },
    speed_kmh: { type: "number" },
    heading: { type: "number" },
    temp_c: { type: "number" },
    rh_pct: { type: "number" },
    heat_index_c: { type: "number" },
    dew_point_c: { type: "number" }
  }
} as const;

export const telemetryEventsSchema = {
  type: "array",
  items: telemetryEventSchema,
  minItems: 1
} as const;

export interface AggregatedMetric {
  bucket: string;
  neighborhood_id: number;
  route_id: string;
  n: number;
  temp_p50: number | null;
  heatindex_p95: number | null;
}

export function computeHeatIndexC(tempC: number, rhPct?: number): number | undefined {
  if (!Number.isFinite(tempC) || !isFiniteNumber(rhPct)) {
    return undefined;
  }
  const rh = rhPct as number;
  const tempF = tempC * 9 / 5 + 32;
  const hiF = -42.379 +
    2.04901523 * tempF +
    10.14333127 * rh -
    0.22475541 * tempF * rh -
    0.00683783 * tempF * tempF -
    0.05481717 * rh * rh +
    0.00122874 * tempF * tempF * rh +
    0.00085282 * tempF * rh * rh -
    0.00000199 * tempF * tempF * rh * rh;
  const hiC = (hiF - 32) * 5 / 9;
  return Math.round(hiC * 10) / 10;
}

export function computeDewPointC(tempC: number, rhPct?: number): number | undefined {
  if (!Number.isFinite(tempC) || !isFiniteNumber(rhPct)) {
    return undefined;
  }
  const rh = rhPct as number;
  if (rh <= 0 || rh > 100) {
    return undefined;
  }
  const a = 17.62;
  const b = 243.12;
  const gamma = (a * tempC) / (b + tempC) + Math.log(rh / 100);
  const dew = (b * gamma) / (a - gamma);
  return Math.round(dew * 10) / 10;
}

function isFiniteNumber(val: number | undefined): val is number {
  return typeof val === "number" && Number.isFinite(val);
}

export function ensureOrderedCoordinates(point: GeoJsonPoint): GeoJsonPoint {
  const [lon, lat] = point.coordinates;
  return {
    type: "Point",
    coordinates: [lon, lat]
  };
}

export const simPayloadSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "route_id",
    "device_id",
    "bus_id",
    "cadence_minutes",
    "sequence"
  ],
  properties: {
    route_id: { type: "string" },
    device_id: { type: "string" },
    bus_id: { type: "string" },
    cadence_minutes: { type: "integer", minimum: 1 },
    loop: { type: "boolean" },
    sequence: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["lon", "lat", "temp_c"],
        properties: {
          lon: { type: "number" },
          lat: { type: "number" },
          temp_c: { type: "number" },
          rh_pct: { type: "number" },
          speed_kmh: { type: "number" },
          heading: { type: "number" }
        }
      }
    }
  }
} as const;

export type SimPayload = {
  route_id: string;
  device_id: string;
  bus_id: string;
  cadence_minutes: number;
  loop?: boolean;
  sequence: Array<{
    lon: number;
    lat: number;
    temp_c: number;
    rh_pct?: number;
    speed_kmh?: number;
    heading?: number;
  }>;
};
