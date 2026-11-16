# task_270 — ротация ключа релейера: газ перевода из оценки, все сети проверить до первой отправки

Находка дежурного: `qa-workspace/quality/findings/2026-11-16-relayer-key-rotation-cannot-sweep-arbitrum.md` (S3).

## Симптом

`docker exec lp_relayer_prod node relayer.mjs rotate` (аварийная смена горячего ключа) не может перевести остаток с
Arbitrum. `sweep` подписывает перевод с `gas: 21_000n`, а Arbitrum требует для простого перевода больше: газ включает
L1-компоненту. Порядок сетей `RELAYER_CHAINS = [8453, 42161, 130]` (`insight/relayer/chains.ts:15`), поэтому Base успевает
уйти на новый ключ, Arbitrum бросает, ключ не продвигается (`rotate.ts:99` не достигается), а Unichain не тронут. Сервис
остаётся на старом ключе с пустым Base.

## Доказательство

```
insight/relayer/rotate.ts
 45  const maxFee = fees.maxFeePerGas * 2n;
 46  const fee = 21_000n * maxFee + l1 * 2n;
 49  const raw = await old.signTransaction({ type: "eip1559", chainId, to, value, gas: 21_000n, … });

$ curl -s -X POST https://arb1.arbitrum.io/rpc -H 'content-type: application/json' \
  --data '{"jsonrpc":"2.0","id":1,"method":"eth_estimateGas","params":[{"from":"0x2611000000000000000000000000000000000001","to":"0x000000000000000000000000000000000000dEaD","value":"0x0"}]}'
{"jsonrpc":"2.0","id":1,"result":"0x5408"}     # 21 512
$ (то же на https://mainnet.base.org)
{"jsonrpc":"2.0","id":1,"result":"0x5208"}     # 21 000
```

## Что делать

1. В `sweep` взять газ из оценки: `const est = await client.estimateGas({ account: old.address, to, data: "0x", value: 1n });`
   (`RelayerClient.estimateGas` уже есть, `insight/relayer/price.ts:23`), `const gas = (est * 12n) / 10n;`.
   `fee = gas * maxFee + l1 * 2n` (на OP-stack L1-плата отдельно — `estimateTransferL1Fee`, на Arbitrum она уже в `est`,
   а `estimateTransferL1Fee` даёт 0). Подписывать с этим `gas`.
2. Разделить `sweep` на `prepareSweep` (баланс, оценка, подпись — без отправки) и `send`. В `rotate` сначала
   подготовить переводы на **всех** сетях; если хоть одна подготовка бросила, выйти с ошибкой «nothing moved» до
   первого `sendRawTransaction`, lock-файл снять (`finally` уже есть), ключ не продвигать.
3. После успешной подготовки отправлять по сетям, как сейчас, с ожиданием квитанции.
4. Комментарий в шапке `rotate.ts` (шаг 4) обновить: «minus the transfer's own estimated fee».

## Как проверить

1. Новый юнит `insight/relayer/rotate.test.ts` с фейковыми клиентами: у Arbitrum `estimateGas` → 21 512n → подписанный
   перевод (раскодировать `parseTransaction`) имеет `gas ≥ 21 512`, `value = balance − gas·maxFee − l1·2 > 0`.
2. Юнит: `estimateGas` у одной из трёх сетей бросает → `sendRawTransaction` не вызван ни у одной, `promoteNextKey` не
   вызван, lock-файл удалён, ошибка содержит «nothing moved».
3. `insight/relayer/fork.test.ts` (env-gated) остаётся зелёным/скипнутым.
