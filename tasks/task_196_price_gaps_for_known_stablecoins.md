# task_196 — A known stablecoin the gateway does not price drops out of the price map (USDS on Ethereum since 2026-10-23 00:40Z)

**Status:** done (26.10) in the shared price map, insight 0.5.1 — the engine had the same gap.

Origin: quality finding `qa-workspace/quality/findings/2026-10-23-gateway-stops-pricing-usds-and-the-autopilot-loses-a-manager.md` (S3).

## Symptom

- `/api/prices/1` has 50 tokens and no USDS (`0xdC035D45d973E3EC169d2276DDab16f1e407384F`).
- The LP autopilot (task_193) logs `eth-vol-v22 (1) 9/9 in range $? fees $?` in every pass since 2026-10-23 00:40:51Z.
  Before that it was `$16.01`. The manager `0x66607df8a51965C7C2fC7ddA8BEf1B8b95C85991` has a USDT/USDS position
  (salt `0xb7b71c7a…`).

## Evidence (2026-10-23 ≈07:55Z)

```bash
curl -sS https://unisafe.envelop.is/api/prices/1 | jq '.prices["0xdc035d45d973e3ec169d2276ddab16f1e407384f"]'
# null
# the gateway itself, with EXPLORE_HEADERS from config/discovery.ts:
curl -sS "https://interface.gateway.uniswap.org/v2/uniswap.explore.v1.ExploreStatsService/ExploreStats?connect=v1&encoding=json&message=%7B%22chainId%22%3A%221%22%7D" \
  -H "x-request-source: uniswap-web" -H "origin: https://app.uniswap.org" -H "accept: application/json" -H "user-agent: Mozilla/5.0 …" \
  | jq -c '[.stats.poolStats[]|select(.token1.symbol=="USDS")|{t0:.token0.symbol,p0:.token0.price.value,p1:.token1.price,tvl:.totalLiquidity.value}]'
# [{"t0":"USDT","p0":1,"p1":null,"tvl":50066591.2},{"t0":"PYUSD","p0":1.0001,"p1":null,"tvl":44160984.4}]
```

## Root cause

- `fetchGatewayTokenPrices` (`src/lib/data/gatewayPrices.ts`) only takes tokens whose `price.value` is a finite
  number > 0. The gateway currently returns USDS with `price: null` in both USDS pools. Since task_189 the gateway is
  the only price source, so USDS is simply absent.
- `mcp/autopilot.ts` `usdOf` returns `undefined` for an unpriced token. `sum()` turns the position value and the
  whole manager total into `undefined`. `decideRecenter` (`mcp/autopilot.decide.ts:93`) and `decideMove` (`:177`)
  then `hold` with "position value … unknown". So the USDT/USDS position will not be recentered when it leaves its
  range.
- USDS is in `config/stablecoins.ts` (line 19), and the app already knows it is a USD stablecoin.

## What to do

1. In the price map (`fetchGatewayTokenPrices` or `tokenPricesUsd`): when a token from `stablecoinsFor(chainId)` has
   no gateway price but appears in a pool whose other side is priced, derive it from that partner. For a stable/stable
   pair, use the partner's price; if the pool's current price is at hand, use partner × pool price. Record which
   tokens were derived (`derived: [...]` in the payload, or a log line) so the gap stays visible.
   Alternative: read the token's Chainlink USD feed where one exists (USDS/USD on mainnet
   `0xfF30586cD0F29eD462364C7e81375FC0C71219b1`). This costs an RPC read per gap and a feed table in the app.
2. Do not price non-stable tokens this way. A missing price for a volatile token stays missing (task_078:
   "a missing price must not read as zero").
3. `mcp/autopilot.ts` summary: print the manager total over the priced positions plus "N unpriced", not `$?` for the
   whole manager. Per-position decisions stay as they are.
4. Check the frontend consumers of `/api/prices/1` (portfolio Total value, allocate USD pre-swap) for USDS pools on
   Ethereum. If allocate into USDT/USDS is blocked without the price, note it in the MR. Step 1 fixes it.

## Tests

- `gatewayPrices` test: a live-shaped `poolStats` with `USDT(price 1)/USDS(price null)` → map contains USDS ≈ 1,
  marked derived. `ETH(price)/XYZ(null)` where XYZ is not in `STABLECOINS` → XYZ absent.
- `autopilot` summary formatting with one unpriced position.

## How to verify

- While the gateway still returns USDS with `price: null`:
  `curl -s https://unisafe.envelop.is/api/prices/1 | jq '.prices["0xdc035d45d973e3ec169d2276ddab16f1e407384f"]'`
  → a number in [0.98, 1.02].
- `journalctl --user -u lp-autopilot.service --since -1h | grep eth-vol-v22` → a dollar figure, no `$?`.

## Что сделано (26.10, insight 0.5.1)

Найдено на старом боте (task_193, выводится). Проверено для движка `run`: он берёт цены из insight `/v2/prices`, а тот —
из того же `fetchGatewayTokenPricesStrict`. Дыра та же: при `price: null` у USDS `usdOf` → `undefined`, у позиции нет
`valueUsd`/`feesUsd`, и `pays()` держит recenter («no fee rate known»). Сейчас (26.10 ≈09:30Z) шлюз USDS снова
оценивает (`/v2/prices/1` → 1.001), но структурно дыра была.

- `src/lib/data/gatewayPrices.ts`: `gatewayPriceMap` — токен из `stablecoinsFor(chainId)` без цены шлюза берёт цену
  стейблкоина, с которым он в одном пуле и который оценён шлюзом. Только stable/stable: волатильный токен и стейблкоин
  в паре только с волатильным остаются без цены (task_078). `fetchGatewayTokenPricesStrict` отдаёт `derived: [...]`,
  когда такие есть — его видят `/api/prices/<chain>` приложения и insight `get_prices`/`/v2/prices` (`derived`,
  суженный до `tokens`).
- insight 0.5.1 (`package.json`, lock, `server.json`, `VERSION`), описание `get_prices`, скил `references/tools.md`.
- Тесты: `gatewayPrices.test.ts` (USDT/USDS null → USDS = цена USDT, `derived`; WETH/XYZ null → XYZ нет; USDS в паре с
  WETH → нет), `insight/service/prices.test.ts` (`derived` проходит и сужается).
- Пп. 3–4 (сводка старого бота, фронт) не делались: бот выводится, а п.1 чинит и фронт.
