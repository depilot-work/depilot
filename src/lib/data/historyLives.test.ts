import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { splitLives } from "@/lib/data/historyLives";
import type { PositionHistory } from "@/lib/data/positionHistory";

// Один salt, два открытия: так выглядит индекс после «вывел всё → вложил снова» (task_184).
const T1 = 1_000_000; // первое открытие
const T2 = 2_000_000; // переоткрытие — `openedAt` живой позиции

const reopened = (over: Partial<PositionHistory> = {}): PositionHistory => ({
  events: [
    { kind: "open", time: T1 },
    { kind: "fees", time: T1 + 100, fees0: 5n, fees1: 7n },
    { kind: "recenter", time: T1 + 100 },
    { kind: "fees", time: T1 + 500, fees0: 3n, fees1: 1n }, // закрытие первого открытия
    { kind: "fees", time: T2 + 50, fees0: 2n, fees1: 4n },
  ],
  entry: { amount0: 1_000n, amount1: 2_000n }, // индекс сложил вложения обоих открытий
  lifetimeFees0: 10n,
  lifetimeFees1: 12n,
  truncated: false,
  poolId: "0xaa" as Hex,
  openedAt: T1,
  ...over,
});

describe("splitLives", () => {
  it("текущее открытие — только события с `openedAt` и позже, со своим `open`", () => {
    const { current } = splitLives(reopened(), T2);
    expect(current.events).toEqual([
      { kind: "open", time: T2 },
      { kind: "fees", time: T2 + 50, fees0: 2n, fees1: 4n },
    ]);
    expect(current.openedAt).toBe(T2);
  });

  it("комиссии текущего — сумма его событий, прошлые получают остаток, и вместе это итог индекса", () => {
    const { current, earlier } = splitLives(reopened(), T2);
    expect([current.lifetimeFees0, current.lifetimeFees1]).toEqual([2n, 4n]);
    expect([earlier?.lifetimeFees0, earlier?.lifetimeFees1]).toEqual([8n, 8n]);
  });

  it("`entry` за все открытия отбрасывается: IL и процент от него были бы неверны", () => {
    const { current, earlier } = splitLives(reopened(), T2);
    expect(current.entry).toBeUndefined();
    expect(earlier?.entry).toBeUndefined();
  });

  it("прошлые открытия сохраняют свой пул, исходное `openedAt` и события", () => {
    const { earlier } = splitLives(reopened(), T2);
    expect(earlier?.poolId).toBe("0xaa");
    expect(earlier?.openedAt).toBe(T1);
    expect(earlier?.events.map((e) => e.kind)).toEqual(["open", "fees", "recenter", "fees"]);
  });

  it("одно открытие — история возвращается как есть, вместе с `entry`", () => {
    const h = reopened({ events: [{ kind: "open", time: T2 }, { kind: "fees", time: T2 + 1, fees0: 1n }] });
    const out = splitLives(h, T2);
    expect(out.current).toBe(h);
    expect(out.earlier).toBeUndefined();
  });

  it("события без времени не делятся: границу провести не по чему", () => {
    const h = reopened({ events: [{ kind: "open" }, { kind: "fees", fees0: 10n, fees1: 12n }] });
    const out = splitLives(h, T2);
    expect(out.current).toBe(h);
    expect(out.earlier).toBeUndefined();
  });

  it("без `openedAt` ничего не делится", () => {
    const h = reopened();
    expect(splitLives(h, 0).current).toBe(h);
  });

  it("события в секунду переоткрытия относятся к текущему открытию", () => {
    const h = reopened({
      events: [
        { kind: "open", time: T1 },
        { kind: "open", time: T2 },
        { kind: "fees", time: T2, fees0: 1n, fees1: 0n },
      ],
      lifetimeFees0: 1n,
      lifetimeFees1: 0n,
    });
    const { current, earlier } = splitLives(h, T2);
    expect(current.events).toEqual([
      { kind: "open", time: T2 },
      { kind: "fees", time: T2, fees0: 1n, fees1: 0n },
    ]);
    expect(current.lifetimeFees0).toBe(1n);
    expect(earlier?.lifetimeFees0).toBe(0n);
  });
});
