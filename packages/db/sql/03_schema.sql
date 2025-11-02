CREATE TABLE IF NOT EXISTS neighborhood(
  id   SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  geom geometry(MultiPolygon,4326) NOT NULL
);
CREATE INDEX IF NOT EXISTS neighborhood_gix ON neighborhood USING GIST (geom);

CREATE TABLE IF NOT EXISTS measurement(
  id BIGSERIAL PRIMARY KEY,
  ts timestamptz NOT NULL,
  device_id TEXT NOT NULL,
  bus_id    TEXT NOT NULL,
  route_id  TEXT NOT NULL,
  loc geometry(Point,4326) NOT NULL,
  speed_kmh REAL,
  heading   REAL,
  temp_c    REAL NOT NULL,
  rh_pct    REAL,
  heat_index_c REAL,
  dew_point_c  REAL
);
CREATE INDEX IF NOT EXISTS meas_ts_ix        ON measurement (ts);
CREATE INDEX IF NOT EXISTS meas_route_ts_ix  ON measurement (route_id, ts);
CREATE INDEX IF NOT EXISTS meas_loc_gix      ON measurement USING GIST (loc);
