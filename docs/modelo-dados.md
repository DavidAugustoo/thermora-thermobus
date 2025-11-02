# Modelo de dados Thermobus

Este guia explica, em linguagem direta, tudo o que é guardado no banco local usado pelo projeto. A ideia é conseguir ler os números que aparecem nas consultas e entender o sentido de cada coluna.

## Visão geral rápida

1. **neighborhood** guarda os bairros (polígonos) onde o ônibus passa.
2. **measurement** recebe cada leitura crua enviada pelo dispositivo de telemetria.
3. **agg_nb_15m** é uma visão materializada que resume as medições a cada 15 minutos por bairro e rota.

```
telemetria -> measurement -> (refresh) -> agg_nb_15m
              \_ cruza com neighborhood usando ST_Intersects
```

Sempre que chega uma nova leitura, ela entra em `measurement`. Um job faz o `REFRESH MATERIALIZED VIEW` e gera os indicadores consolidados em `agg_nb_15m` usando os polígonos de `neighborhood` para saber em que região o ônibus estava.

## Tabela neighborhood

| Coluna | Tipo | Para que serve | Por que é importante |
| ------ | ---- | -------------- | -------------------- |
| `id` | `serial` | Identificador sequencial do bairro | É a chave que aparece na visão agregada e nos joins |
| `name` | `text` | Nome do bairro (ex.: "Centro Histórico") | Fica legível para dashboards e filtros |
| `geom` | `geometry(MultiPolygon, 4326)` | Desenho do bairro em coordenadas WGS-84 | Permite casar a posição do ônibus com a região correta |

Como usar: quando você quer saber os bairros cadastrados, roda `SELECT id, name FROM neighborhood;`. Se precisar conferir limites, ferramentas GIS conseguem abrir a coluna `geom`.

## Tabela measurement

Cada linha é um evento cru que veio do ônibus. As colunas estão agrupadas por categoria para facilitar a leitura.

### Identificação do evento
- `id` (`bigserial`): código único da leitura. Útil para auditoria ou investigações específicas.
- `ts` (`timestamptz`): data e hora em UTC. É o eixo principal para gráficos e agregações.

### Quem enviou e em qual veículo/rota
- `device_id` (`text`): identifica o hardware. Ajuda a entender problemas de sensor.
- `bus_id` (`text`): placa ou código do ônibus real. Permite cruzar com manutenção, horários etc.
- `route_id` (`text`): linha em que o ônibus estava. Base para relatórios por rota.

### Localização
- `loc` (`geometry(Point, 4326)`): longitude e latitude do ônibus. É com ela que determinamos o bairro (`ST_Intersects`) e dá suporte a mapas.
- Índices espaciais (`GIST`) aceleram buscas por região.

### Dados de movimento
- `speed_kmh` (`real`, opcional): velocidade no momento do registro. Ajuda a separar leituras em movimento/parado e entender contexto.
- `heading` (`real`, opcional): rumo (graus). Útil para análises de direção versus clima.

### Clima dentro do ônibus
- `temp_c` (`real`): temperatura em °C. Métrica principal de conforto.
- `rh_pct` (`real`, opcional): umidade relativa do ar (%). Alimenta cálculos de conforto térmico.
- `heat_index_c` (`real`, opcional): índice de calor enviado pelo dispositivo. Se vier vazio, o back-end calcula.
- `dew_point_c` (`real`, opcional): ponto de orvalho. Também preenchido pelo servidor quando não chega do campo.

As colunas de clima são enriquecidas pelo módulo `apps/api/src/telemetry.ts`: se um valor faltar, ele é calculado antes de gravar no banco. Isso mantém o conjunto consistente.

### Como ler esses dados
- "Quantas leituras chegaram na última hora?" → `SELECT count(*) FROM measurement WHERE ts >= now() - interval '1 hour';`
- "Qual foi a temperatura média da rota 930P-10 hoje?" → `SELECT avg(temp_c) FROM measurement WHERE route_id = '930P-10' AND ts::date = current_date;`
- Para ver o bairro de uma leitura específica: `SELECT n.name FROM measurement m JOIN neighborhood n ON ST_Intersects(m.loc, n.geom) WHERE m.id = ...;`

## Visão materializada agg_nb_15m

A visão já traz os dados resumidos para consumo rápido. Cada linha representa um intervalo de quinze minutos, um bairro e uma rota.

| Coluna | Tipo | Significado | Uso típico |
| ------ | ---- | ----------- | ---------- |
| `bucket` | `timestamptz` | Início do bloco de 15 min (arredondado para baixo) | Eixo de tempo para gráficos agregados |
| `neighborhood_id` | `int` | Bairro da visão (vem de `neighborhood.id`) | Permite agrupar/filtrar por região |
| `route_id` | `text` | Rota atendida naquele bloco | Permite cortes por linha |
| `n` | `bigint` | Quantidade de leituras dentro do bloco | Indica cobertura. Número muito baixo = possível buraco de dados |
| `temp_p50` | `numeric` | Mediana da temperatura (percentil 50) | Temperatura “típica” do período, menos sensível a outliers |
| `heatindex_p95` | `numeric` | Percentil 95 do índice de calor | Aproxima o pior cenário do intervalo |

O `REFRESH MATERIALIZED VIEW` executado no boot e pelo cron interno recalcula essa visão. Como existe um índice único em `(bucket, neighborhood_id, route_id)`, as consultas por período ficam rápidas.

### Exemplo de leitura
```
 bucket:        2024-08-08T14:00:00Z
 neighborhood:  Centro Histórico (id = 1)
 route_id:      930P-10
 n:             28 leituras
 temp_p50:      30.2 °C
 heatindex_p95: 37.4 °C
```
Interpretação: entre 14:00 e 14:15 UTC, a linha 930P-10 dentro do Centro Histórico teve 28 leituras; metade delas ficou até 30,2 °C e o extremo superior (percentil 95) do índice de calor atingiu 37,4 °C.

## Como as peças se conectam
1. **Ingestão**: `POST /ingest` recebe um lote de eventos, enriquece dados de clima e insere em `measurement`.
2. **Georreferenciamento**: cada inserção já possui `loc`. Os agregados usam `ST_Intersects` para descobrir qual `neighborhood` contém aquele ponto.
3. **Agregação**: `refreshAggNb15m` recalcula a visão materializada. O primeiro refresh roda sem `CONCURRENTLY` e os demais usam `CONCURRENTLY` para não bloquear.
4. **Consumo**: dashboards pedem `GET /metrics/nb-15m` filtrando por bairro, rota e período. O endpoint simplesmente devolve o conteúdo da visão.

Visualmente:
```
[Sensor no ônibus]
      |
      v
measurement (dados crus + índices calculados)
      |
      +--> Join com neighborhood (localização)
      |
      v
agg_nb_15m (resumo 15 min) -> API / dashboards
```

## Dicas para análises
- Sempre confira `n`: ele mostra se o bloco tem amostragem suficiente para confiar nos percentis.
- Use `temp_p50` para entender o comportamento central e `heatindex_p95` para identificar exposições críticas.
- Quando um valor em `agg_nb_15m` chamar atenção, volte em `measurement` filtrando `route_id`, `ts` dentro do bloco e, se preciso, use `ST_Within` / `ST_DWithin` para análises mais finas.
- Os seeds de `neighborhood` são placeholders. Em produção, substitua por polígonos oficiais para que as associações reflitam a cidade real.

Com este documento em mãos, você consegue enxergar cada coluna como um pedaço do ciclo: da leitura bruta, passando pelo enriquecimento, chegando na visão que alimenta relatórios.
