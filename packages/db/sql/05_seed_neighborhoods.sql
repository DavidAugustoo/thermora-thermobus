INSERT INTO neighborhood (name, geom)
VALUES
  (
    'Centro Histórico',
    ST_SetSRID(
      ST_GeomFromText(
        'MULTIPOLYGON(((-46.655 -23.565, -46.620 -23.565, -46.620 -23.530, -46.655 -23.530, -46.655 -23.565)))'
      ),
      4326
    )
  ),
  (
    'Paulista Pinheiros',
    ST_SetSRID(
      ST_GeomFromText(
        'MULTIPOLYGON(((-46.715 -23.580, -46.660 -23.580, -46.660 -23.540, -46.715 -23.540, -46.715 -23.580)))'
      ),
      4326
    )
  ),
  (
    'Santo Amaro',
    ST_SetSRID(
      ST_GeomFromText(
        'MULTIPOLYGON(((-46.740 -23.670, -46.680 -23.670, -46.680 -23.620, -46.740 -23.620, -46.740 -23.670)))'
      ),
      4326
    )
  )
ON CONFLICT (name) DO NOTHING;
