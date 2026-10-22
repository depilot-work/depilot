import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { earnedRows, realisedYield, yieldPositions, type YieldPosition } from "@/lib/data/realisedYield";
import type { PositionHistory } from "@/lib/data/positionHistory";
import type { PositionView } from "@/lib/types";

// Этот файл про то, чего число НЕ должно делать: выдумывать знаменатель, считать неизвестный токен
// по доллару, молча прятать недоучёт и делить на ноль. Счастливый путь здесь один, остальное —
// границы.

const USDC = "0x0000000000000000000000000000000000000001" as Address;
const WETH = "0x0000000000000000000000000000000000000002" as Address;

const NOW = 1_700_000_000_000; // мс
const DAY = 24 * 60 * 60;

const prices =
  (map: Record<string, number>) =>
  (a: Address): number | undefined =>
    map[a.toLowerCase()];

const both = prices({ [USDC.toLowerCase()]: 1, [WETH.toLowerCase()]: 2000 });

const history = (over: Partial<PositionHistory> = {}): PositionHistory => ({
  events: [{ kind: "open" }],
  lifetimeFees0: 0n,
  lifetimeFees1: 0n,
  truncated: false,
  ...over,
});

const pos = (over: Partial<YieldPosition> = {}): YieldPosition => ({
  currency0: USDC,
  currency1: USDC,
  decimals0: 6,
  decimals1: 6,
  fees0: 0n,
  fees1: 0n,
  openedAt: NOW / 1000 - 365 * DAY, // ровно год назад — аннуализация становится тождественной
  history: history(),
  ...over,
});

describe("realisedYield — числитель", () => {
  it("складывает собранные и ещё не собранные комиссии: и то и другое уже заработано", () => {
    // 10 USDC собрано + 5 USDC лежит нетронутыми = 15.
    const out = realisedYield(
      [pos({ fees0: 5_000_000n, history: history({ lifetimeFees0: 10_000_000n }) })],
      both,
      NOW,
      0,
    );
    expect(out?.feesUsd).toBeCloseTo(15, 6);
  });

  it("считает вторую ногу по её цене, а не по доллару", () => {
    // 0.01 WETH при $2000 = $20. Наивная модель дала бы $0.01.
    const out = realisedYield(
      [pos({ currency1: WETH, decimals1: 18, fees1: 10_000_000_000_000_000n })],
      both,
      NOW,
      0,
    );
    expect(out?.feesUsd).toBeCloseTo(20, 6);
  });

  it("неизвестная цена даёт ноль, а не доллар за штуку", () => {
    // То же правило, что в `amountUsd` (valuation.ts:14): выдуманная цена волатильной ноги — это
    // вклад, которого нет.
    const out = realisedYield(
      [pos({ currency1: WETH, decimals1: 18, fees1: 10_000_000_000_000_000n })],
      prices({ [USDC.toLowerCase()]: 1 }),
      NOW,
      0,
    );
    expect(out?.feesUsd).toBe(0);
  });

  it("суммирует по всем позициям менеджера", () => {
    const out = realisedYield(
      [
        pos({ history: history({ lifetimeFees0: 3_000_000n }) }),
        pos({ history: history({ lifetimeFees0: 7_000_000n }) }),
      ],
      both,
      NOW,
      0,
    );
    expect(out?.feesUsd).toBeCloseTo(10, 6);
    expect(out?.positions).toBe(2);
  });
});

describe("realisedYield — процент годовых", () => {
  it("за ровно год процент равен доле от вложенного", () => {
    // $100 внесено, $8 заработано за год ⇒ 8 % годовых.
    const out = realisedYield(
      [
        pos({
          history: history({ lifetimeFees0: 8_000_000n, entry: { amount0: 100_000_000n, amount1: 0n } }),
        }),
      ],
      both,
      NOW,
      0,
    );
    expect(out?.pct).toBeCloseTo(8, 6);
  });

  it("аннуализирует короткий срок: полгода при тех же деньгах дают вдвое больше годовых", () => {
    const out = realisedYield(
      [
        pos({
          openedAt: NOW / 1000 - 182.5 * DAY,
          history: history({ lifetimeFees0: 8_000_000n, entry: { amount0: 100_000_000n, amount1: 0n } }),
        }),
      ],
      both,
      NOW,
      0,
    );
    expect(out?.pct).toBeCloseTo(16, 4);
  });

  it("без `entry` процента нет вовсе — это «не знаем», а не ноль", () => {
    // `entryAmount` отсутствует, когда цену на блоке открытия взять не удалось; в типе
    // `OraclePosition` это оговорено дословно. Ноль здесь был бы уверенным враньём.
    const out = realisedYield([pos({ history: history({ lifetimeFees0: 8_000_000n }) })], both, NOW, 0);
    expect(out?.feesUsd).toBeCloseTo(8, 6);
    expect(out?.pct).toBeUndefined();
  });

  it("позиция без `entry` не портит процент остальных, но её комиссии в долларах остаются", () => {
    // Иначе процент считался бы от неполного знаменателя и оказался бы завышен.
    const out = realisedYield(
      [
        pos({ history: history({ lifetimeFees0: 8_000_000n, entry: { amount0: 100_000_000n, amount1: 0n } }) }),
        pos({ history: history({ lifetimeFees0: 5_000_000n }) }),
      ],
      both,
      NOW,
      0,
    );
    expect(out?.feesUsd).toBeCloseTo(13, 6);
    expect(out?.pct).toBeCloseTo(8, 6);
  });

  it("нулевой возраст не даёт деления на ноль", () => {
    const out = realisedYield(
      [
        pos({
          openedAt: NOW / 1000,
          history: history({ lifetimeFees0: 1_000_000n, entry: { amount0: 100_000_000n, amount1: 0n } }),
        }),
      ],
      both,
      NOW,
      0,
    );
    expect(out?.pct).toBeUndefined();
    expect(Number.isFinite(out?.feesUsd)).toBe(true);
  });

  it("нулевой знаменатель тоже: позиция с нулевым вложением в процент не входит", () => {
    const out = realisedYield(
      [pos({ history: history({ lifetimeFees0: 1_000_000n, entry: { amount0: 0n, amount1: 0n } }) })],
      both,
      NOW,
      0,
    );
    expect(out?.pct).toBeUndefined();
  });
});

describe("realisedYield — нижняя граница", () => {
  it("`recenter` в истории означает, что часть заработанного в учёт не попала", () => {
    const out = realisedYield(
      [pos({ history: history({ events: [{ kind: "open" }, { kind: "recenter" }] }) })],
      both,
      NOW,
      0,
    );
    expect(out?.lowerBound).toBe(true);
  });

  it("`reinvest` тоже: он реализует комиссии и сообщает только добавленную ликвидность", () => {
    const out = realisedYield(
      [pos({ history: history({ events: [{ kind: "open" }, { kind: "reinvest" }] }) })],
      both,
      NOW,
      0,
    );
    expect(out?.lowerBound).toBe(true);
  });

  it("более поздний честный сбор НЕ снимает пометку: пропавшая сумма пропала навсегда", () => {
    const out = realisedYield(
      [
        pos({
          history: history({
            events: [{ kind: "open" }, { kind: "recenter" }, { kind: "fees", fees0: 1n, fees1: 0n }],
            lifetimeFees0: 1n,
          }),
        }),
      ],
      both,
      NOW,
      0,
    );
    expect(out?.lowerBound).toBe(true);
  });

  it("без таких событий пометки нет", () => {
    const out = realisedYield(
      [pos({ history: history({ events: [{ kind: "open" }, { kind: "fees", fees0: 1n, fees1: 0n }] }) })],
      both,
      NOW,
      0,
    );
    expect(out?.lowerBound).toBe(false);
  });

  it("одной позиции с рецентром хватает, чтобы пометить весь менеджер", () => {
    const out = realisedYield(
      [pos(), pos({ history: history({ events: [{ kind: "open" }, { kind: "recenter" }] }) })],
      both,
      NOW,
      0,
    );
    expect(out?.lowerBound).toBe(true);
  });
});

describe("realisedYield — прочее", () => {
  it("без позиций возвращает undefined, а не нулевой отчёт", () => {
    expect(realisedYield([], both, NOW, 0)).toBeUndefined();
    expect(realisedYield(undefined, both, NOW, 0)).toBeUndefined();
  });

  it("`sinceMs` — самая старая позиция: «заработано» считается с этого дня", () => {
    const older = NOW / 1000 - 400 * DAY;
    const out = realisedYield([pos(), pos({ openedAt: older })], both, NOW, 0);
    expect(out?.sinceMs).toBe(older * 1000);
  });

  it("позиция без индексированной истории даёт только несобранные комиссии и не роняет расчёт", () => {
    const out = realisedYield([pos({ history: undefined, fees0: 2_000_000n })], both, NOW, 0);
    expect(out?.feesUsd).toBeCloseTo(2, 6);
    expect(out?.pct).toBeUndefined();
    expect(out?.lowerBound).toBe(false);
  });
});

describe("realisedYield — протокольная доля", () => {
  // До task_076 на экране стояло валовое: 10 %, которые уходят в казну, не показывались нигде, хотя
  // FAQ обещает их прямым текстом, а модалка сбора считала долю уже давно.
  const ten = 1_000; // bps

  it("«заработано» — это то, что осталось после доли", () => {
    const out = realisedYield([pos({ fees0: 10_000_000n })], both, NOW, ten);
    expect(out?.grossUsd).toBeCloseTo(10, 6);
    expect(out?.protocolFeeUsd).toBeCloseTo(1, 6);
    expect(out?.feesUsd).toBeCloseTo(9, 6);
  });

  it("доля берётся и с несобранных: их тоже скимнут, когда реализуют", () => {
    // Иначе число проседало бы при каждом прогоне оператора — ровно тот прыжок, который эта работа
    // и убирает.
    const unclaimed = realisedYield([pos({ fees0: 10_000_000n })], both, NOW, ten);
    const collected = realisedYield(
      [pos({ history: history({ lifetimeFees0: 10_000_000n }) })],
      both,
      NOW,
      ten,
    );
    expect(unclaimed?.feesUsd).toBeCloseTo(collected?.feesUsd ?? -1, 6);
  });

  it("процент годовых считается от чистого, а не от валового", () => {
    // $100 внесено, $8 валовых за год, доля 10 % ⇒ 7.2 % годовых, а не 8.
    const out = realisedYield(
      [pos({ history: history({ lifetimeFees0: 8_000_000n, entry: { amount0: 100_000_000n, amount1: 0n } }) })],
      both,
      NOW,
      ten,
    );
    expect(out?.pct).toBeCloseTo(7.2, 6);
  });

  it("валовое равно сумме своих частей", () => {
    const out = realisedYield(
      [pos({ fees0: 3_000_000n, history: history({ lifetimeFees0: 7_000_000n }) })],
      both,
      NOW,
      ten,
    );
    expect(out?.unclaimedUsd).toBeCloseTo(3, 6);
    expect(out?.collectedUsd).toBeCloseTo(7, 6);
    expect(out?.grossUsd).toBeCloseTo((out?.unclaimedUsd ?? 0) + (out?.collectedUsd ?? 0), 9);
    expect(out?.feesUsd).toBeCloseTo((out?.grossUsd ?? 0) - (out?.protocolFeeUsd ?? 0), 9);
  });

  it("нулевая ставка ничего не отнимает", () => {
    const out = realisedYield([pos({ fees0: 10_000_000n })], both, NOW, 0);
    expect(out?.feesUsd).toBeCloseTo(out?.grossUsd ?? -1, 9);
    expect(out?.protocolFeeUsd).toBe(0);
  });

  it("мусорная ставка не делает «заработано» отрицательным и не дарит сверху", () => {
    expect(realisedYield([pos({ fees0: 10_000_000n })], both, NOW, 99_000)?.feesUsd).toBe(0);
    expect(realisedYield([pos({ fees0: 10_000_000n })], both, NOW, -500)?.feesUsd).toBeCloseTo(10, 6);
    expect(realisedYield([pos({ fees0: 10_000_000n })], both, NOW, Number.NaN)?.feesUsd).toBeCloseTo(10, 6);
  });
});

describe("realisedYield — молчаливые операции", () => {
  // Правило завязано на ОТСУТСТВИЕ сумм, а не на вид события: когда суммы начнут приходить — из
  // контрактов (task_047) или из граббера, — счётчик обнулится сам, и правки UI не потребуется.
  it("считает операции, реализовавшие комиссии без сумм", () => {
    const out = realisedYield(
      [pos({ history: history({ events: [{ kind: "open" }, { kind: "recenter" }, { kind: "reinvest" }] }) })],
      both,
      NOW,
      0,
    );
    expect(out?.silentOps).toBe(2);
    expect(out?.lowerBound).toBe(true);
  });

  it("та же операция С суммами молчаливой не считается", () => {
    const out = realisedYield(
      [pos({ history: history({ events: [{ kind: "open" }, { kind: "recenter", fees0: 1n, fees1: 0n }] }) })],
      both,
      NOW,
      0,
    );
    expect(out?.silentOps).toBe(0);
    expect(out?.lowerBound).toBe(false);
  });

  it("суммирует по всем позициям менеджера", () => {
    const out = realisedYield(
      [
        pos({ history: history({ events: [{ kind: "open" }, { kind: "recenter" }] }) }),
        pos({ history: history({ events: [{ kind: "open" }, { kind: "recenter" }, { kind: "recenter" }] }) }),
      ],
      both,
      NOW,
      0,
    );
    expect(out?.silentOps).toBe(3);
  });
});

describe("realisedYield — recenter с суммами рядом (task_184)", () => {
  // С v2.1.0 recenter и reinvest эмитят FeesCollected в той же транзакции; индекс отдаёт его
  // отдельным `fees`. Такая операция ничего не спрятала, и «≥» ей не положен.
  it("`fees` в той же транзакции снимает молчаливость", () => {
    const tx = "0x01" as Hex;
    const events = [
      { kind: "open" as const },
      { kind: "fees" as const, tx, fees0: 1n, fees1: 0n },
      { kind: "recenter" as const, tx },
    ];
    const out = realisedYield([pos({ history: history({ events, lifetimeFees0: 1n }) })], both, NOW, 0);
    expect(out?.silentOps).toBe(0);
    expect(out?.lowerBound).toBe(false);
  });

  it("у индекса транзакции нет — пара ищется по времени блока", () => {
    const events = [
      { kind: "open" as const, time: 10 },
      { kind: "fees" as const, time: 20, fees0: 1n, fees1: 0n },
      { kind: "reinvest" as const, time: 20 },
    ];
    expect(realisedYield([pos({ history: history({ events }) })], both, NOW, 0)?.silentOps).toBe(0);
  });

  it("`fees` в другой транзакции не в счёт: старый контракт сумму не сообщил", () => {
    const events = [
      { kind: "open" as const, time: 10 },
      { kind: "recenter" as const, time: 20 },
      { kind: "fees" as const, time: 30, fees0: 1n, fees1: 0n },
    ];
    expect(realisedYield([pos({ history: history({ events }) })], both, NOW, 0)?.silentOps).toBe(1);
  });

  it("без времени и транзакции пары не найти — операция остаётся молчаливой", () => {
    const events = [{ kind: "open" as const }, { kind: "fees" as const, fees0: 1n, fees1: 0n }, { kind: "recenter" as const }];
    expect(realisedYield([pos({ history: history({ events }) })], both, NOW, 0)?.silentOps).toBe(1);
  });
});

describe("yieldPositions — переоткрытый salt (task_184)", () => {
  const KEY = {
    currency0: USDC,
    currency1: USDC,
    fee: 100,
    tickSpacing: 1,
    hooks: "0x0000000000000000000000000000000000000000" as Address,
  };
  const SALT = "0xbeef";
  const T_OLD = NOW / 1000 - 300 * DAY;
  const T_NEW = NOW / 1000 - 10 * DAY;
  const live = {
    salt: SALT as Hex,
    key: KEY,
    fees0: 0n,
    fees1: 0n,
    openedAt: BigInt(T_NEW),
  } as unknown as PositionView;
  const record: PositionHistory = {
    events: [
      { kind: "open", time: T_OLD },
      { kind: "fees", time: T_OLD + DAY, fees0: 90_000_000n, fees1: 0n },
      { kind: "fees", time: T_NEW + DAY, fees0: 1_000_000n, fees1: 0n },
    ],
    entry: { amount0: 200_000_000n, amount1: 0n },
    lifetimeFees0: 91_000_000n,
    lifetimeFees1: 0n,
    truncated: false,
    openedAt: T_OLD,
  };
  const pools = new Map([["0xaa", KEY]]);
  const dec = () => 6;

  it("прошлое открытие идёт отдельной закрытой позицией, итог в долларах не меняется", () => {
    const items = yieldPositions([live], { [SALT]: record }, pools, dec);
    expect(items).toHaveLength(2);
    expect(items[0].history?.lifetimeFees0).toBe(1_000_000n);
    expect(items[1].history?.lifetimeFees0).toBe(90_000_000n);
    expect(realisedYield(items, both, NOW, 0)?.feesUsd).toBeCloseTo(91, 6);
  });

  it("комиссии прошлого открытия не делятся на возраст текущего: процента нет, а не 1600 %", () => {
    // До task_184: $91 за 10 дней от $200 — 1 660 % годовых. `entry` за оба открытия неизвестен
    // для текущего, поэтому честный ответ — «не знаем».
    const items = yieldPositions([live], { [SALT]: record }, pools, dec);
    expect(realisedYield(items, both, NOW, 0)?.pct).toBeUndefined();
  });

  it("«с какого дня» — по первому открытию: заработано с того дня", () => {
    const items = yieldPositions([live], { [SALT]: record }, pools, dec);
    expect(realisedYield(items, both, NOW, 0)?.sinceMs).toBe(T_OLD * 1000);
  });
});

describe("yieldPositions — закрытые позиции", () => {
  // `_pullLiquidity` удаляет запись, когда ликвидность дошла до нуля, поэтому линза о закрытой
  // позиции не знает, а индекс помнит её и её пожизненные комиссии. Считать только по живым значило
  // бы терять всё, что менеджер собрал и потом закрыл.
  const KEY = {
    currency0: USDC,
    currency1: WETH,
    fee: 500,
    tickSpacing: 10,
    hooks: "0x0000000000000000000000000000000000000000" as Address,
  };
  const POOL = "0xaaa1" as Hex;
  const pools = new Map([[POOL, KEY]]);
  const dec = (a: Address) => (a.toLowerCase() === WETH.toLowerCase() ? 18 : 6);

  const livePos = (salt: string): PositionView =>
    ({
      salt: salt as Hex,
      key: KEY,
      tickLower: 0,
      tickUpper: 10,
      liquidity: 1n,
      amount0: 0n,
      amount1: 0n,
      fees0: 1_000_000n,
      fees1: 0n,
      openedAt: BigInt(NOW / 1000 - 30 * DAY),
    }) as unknown as PositionView;

  const closed = (over: Partial<PositionHistory> = {}): PositionHistory =>
    ({ ...history({ lifetimeFees0: 5_000_000n }), poolId: POOL, openedAt: NOW / 1000 - 60 * DAY, ...over });

  it("закрытая позиция вносит собранное и не приносит несобранного", () => {
    const items = yieldPositions([], { "0xdead": closed() }, pools, dec);
    expect(items).toHaveLength(1);
    expect(items[0].fees0).toBe(0n);
    expect(items[0].history?.lifetimeFees0).toBe(5_000_000n);
    expect(realisedYield(items, both, NOW, 0)?.feesUsd).toBeCloseTo(5, 6);
  });

  it("у закрытой позиции отбрасывается `entry`: конец срока неизвестен, процент был бы занижен", () => {
    const items = yieldPositions(
      [],
      { "0xdead": closed({ entry: { amount0: 100_000_000n, amount1: 0n } }) },
      pools,
      dec,
    );
    expect(items[0].history?.entry).toBeUndefined();
    expect(realisedYield(items, both, NOW, 0)?.pct).toBeUndefined();
  });

  it("живая позиция не дублируется своей же записью в индексе", () => {
    const salt = "0xbeef";
    const items = yieldPositions([livePos(salt)], { [salt]: closed() }, pools, dec);
    expect(items).toHaveLength(1);
    expect(items[0].fees0).toBe(1_000_000n);
  });

  it("закрытая позиция без комиссий не добавляется вовсе", () => {
    const items = yieldPositions([], { "0xdead": closed({ lifetimeFees0: 0n, lifetimeFees1: 0n }) }, pools, dec);
    expect(items).toEqual([]);
  });

  it("пул выведен из конфига — позиция пропускается, а не оценивается по доллару за токен", () => {
    const items = yieldPositions([], { "0xdead": closed() }, new Map(), dec);
    expect(items).toEqual([]);
  });

  it("decimals берутся по валютам пула, а не по первой попавшейся", () => {
    const items = yieldPositions([], { "0xdead": closed() }, pools, dec);
    expect(items[0].decimals0).toBe(6);
    expect(items[0].decimals1).toBe(18);
  });
});

describe("earnedRows — числа на экране обязаны сходиться", () => {
  const of = (unclaimedUsd: number, collectedUsd: number, bps: number) =>
    earnedRows({
      feesUsd: (unclaimedUsd + collectedUsd) * (1 - bps / 10_000),
      grossUsd: unclaimedUsd + collectedUsd,
      protocolFeeUsd: (unclaimedUsd + collectedUsd) * (bps / 10_000),
      unclaimedUsd,
      collectedUsd,
      silentOps: 0,
      lowerBound: false,
      positions: 1,
    });

  it("итог равен сумме напечатанных строк, а не отдельно округлённому точному значению", () => {
    // Боевая позиция `arb-vol` WBTC/USDC: 0.04090 + 0.05393 − 0.00948 = 0.08535. Независимое
    // округление печатало «$0.04 + $0.05 − $0.01» под заголовком «$0.09».
    const r = of(0.0409, 0.05393, 1_000)!;
    expect(r.unclaimed).toBe(0.04);
    expect(r.collected).toBe(0.05);
    expect(r.protocolFee).toBe(0.01);
    expect(r.net).toBe(0.08);
    expect(r.unclaimed + r.collected - r.protocolFee).toBeCloseTo(r.net, 9);
  });

  it("правило держится на произвольных суммах", () => {
    for (const [u, c] of [[0.005, 0.005], [1.234, 5.678], [0.999, 0.001], [12.345, 0.055]]) {
      const r = of(u, c, 1_000)!;
      expect(r.unclaimed + r.collected - r.protocolFee).toBeCloseTo(r.net, 9);
    }
  });

  it("без расчёта возвращает undefined, а не нулевой разбор", () => {
    expect(earnedRows(undefined)).toBeUndefined();
  });
});
