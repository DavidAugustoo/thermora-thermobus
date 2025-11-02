import {
  computeDewPointC,
  computeHeatIndexC,
  type TelemetryEvent
} from "@thermobus/common";

export function enrichTelemetry(event: TelemetryEvent): TelemetryEvent {
  const rh = typeof event.rh_pct === "number" ? event.rh_pct : undefined;
  const heatIndex = event.heat_index_c ?? computeHeatIndexC(event.temp_c, rh);
  const dewPoint = event.dew_point_c ?? computeDewPointC(event.temp_c, rh);
  return {
    ...event,
    heat_index_c: heatIndex ?? event.heat_index_c,
    dew_point_c: dewPoint ?? event.dew_point_c
  };
}
