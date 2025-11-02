DROP MATERIALIZED VIEW IF EXISTS agg_nb_15m;
CREATE MATERIALIZED VIEW agg_nb_15m AS
SELECT
  date_trunc('minute', ts) - (extract(minute from ts)::int % 15) * interval '1 minute' AS bucket,
  n.id       AS neighborhood_id,
  m.route_id AS route_id,
  count(*)   AS n,
  percentile_cont(0.50) WITHIN GROUP (ORDER BY m.temp_c)       AS temp_p50,
  percentile_cont(0.95) WITHIN GROUP (ORDER BY m.heat_index_c) AS heatindex_p95
FROM measurement m
JOIN neighborhood n ON ST_Intersects(m.loc, n.geom)
GROUP BY 1, neighborhood_id, route_id
WITH NO DATA;

CREATE UNIQUE INDEX IF NOT EXISTS agg_nb_15m_bucket_nb_route_uidx
  ON agg_nb_15m (bucket, neighborhood_id, route_id);
