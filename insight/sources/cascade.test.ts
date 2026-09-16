import { describe, expect, it } from "vitest";
import { resolve } from "./cascade.js";
import { NoSourceAnswered, SourceUnavailable, type Source } from "./types.js";

type Q = { id: number };

function src(name: Source<Q, string[]>["name"], behaviour: () => Promise<{ data: string[]; indexedToBlock?: number }>, enabled = true): Source<Q, string[]> {
  return { name, enabled, fetch: behaviour };
}

describe("source cascade", () => {
  it("stops at the first source that answers", async () => {
    const a = await resolve<Q, string[]>(
      [
        src("graph", async () => ({ data: ["from graph"], indexedToBlock: 42 })),
        src("oracle", async () => {
          throw new Error("must not be reached");
        }),
      ],
      { id: 1 },
    );
    expect(a.source).toBe("graph");
    expect(a.indexedToBlock).toBe(42);
    expect(a.degraded).toEqual([]);
  });

  // The distinction the whole design rests on. An index that has been asked and has nothing to say is
  // an answer; falling through here would mean a quiet manager silently costs a full log scan, and
  // worse, that two sources can disagree about a position that simply has no history.
  it("treats an empty answer as an answer, not as a miss", async () => {
    const a = await resolve<Q, string[]>(
      [
        src("graph", async () => ({ data: [], indexedToBlock: 7 })),
        src("oracle", async () => ({ data: ["should not be used"] })),
      ],
      { id: 1 },
    );
    expect(a.source).toBe("graph");
    expect(a.data).toEqual([]);
  });

  it("falls through when a source cannot answer, and says why", async () => {
    const a = await resolve<Q, string[]>(
      [
        src("graph", async () => {
          throw new SourceUnavailable("index behind", false);
        }),
        src("oracle", async () => ({ data: ["from oracle"] })),
      ],
      { id: 1 },
    );
    expect(a.source).toBe("oracle");
    expect(a.degraded).toEqual([{ source: "graph", reason: "index behind (transient)", deterministic: false }]);
  });

  it("records a disabled source as a decision rather than a failure", async () => {
    const a = await resolve<Q, string[]>(
      [
        src("graph", async () => ({ data: ["unreachable"] }), false),
        src("oracle", async () => ({ data: ["from oracle"] })),
      ],
      { id: 1 },
    );
    expect(a.source).toBe("oracle");
    expect(a.degraded).toEqual([{ source: "graph", reason: "disabled in config" }]);
  });

  // A source that throws something other than SourceUnavailable has a bug. It must not take down a read
  // another source can serve, and it must not be reported as if the data were merely absent.
  it("survives a source that throws an unexpected error, and marks it as unexpected", async () => {
    const a = await resolve<Q, string[]>(
      [
        src("graph", async () => {
          throw new TypeError("undefined is not a function");
        }),
        src("oracle", async () => ({ data: ["from oracle"] })),
      ],
      { id: 1 },
    );
    expect(a.source).toBe("oracle");
    expect(a.degraded[0].reason).toMatch(/^unexpected TypeError/);
  });

  it("carries the whole trail when nothing answers", async () => {
    await expect(
      resolve<Q, string[]>(
        [
          src("graph", async () => {
            throw new SourceUnavailable("not covered", true);
          }),
          src("oracle", async () => {
            throw new SourceUnavailable("upstream 503", false);
          }),
          src("chain", async () => ({ data: [] }), false),
        ],
        { id: 1 },
      ),
    ).rejects.toThrow(NoSourceAnswered);
  });

  it("keeps the degradation trail in preference order", async () => {
    const a = await resolve<Q, string[]>(
      [
        src("graph", async () => {
          throw new SourceUnavailable("cold", true);
        }, true),
        src("oracle", async () => {
          throw new SourceUnavailable("down", false);
        }),
        src("chain", async () => ({ data: ["scanned"] })),
      ],
      { id: 1 },
    );
    expect(a.source).toBe("chain");
    expect(a.degraded.map((d) => d.source)).toEqual(["graph", "oracle"]);
  });
});

// task_114: 404 and 503 were the same NoSourceAnswered. The trail now says which it is.
describe("NoSourceAnswered.notFound", () => {
  const trail = (...d: Array<[boolean | undefined, string?]>) =>
    new NoSourceAnswered(d.map(([deterministic, reason], i) => ({ source: "graph" as const, reason: reason ?? `r${i}`, deterministic })));

  it("is true when every asked source answered 'not here'", () => {
    expect(trail([true], [true]).notFound).toBe(true);
    expect(trail([true], [undefined, "disabled in config"]).notFound).toBe(true);
  });

  it("is false when any source could not be asked, or none was asked", () => {
    expect(trail([true], [false]).notFound).toBe(false);
    expect(trail([undefined, "disabled in config"]).notFound).toBe(false);
    expect(trail([undefined, "unexpected TypeError: x"]).notFound).toBe(false);
  });

  it("is what resolve() records for each declined source", async () => {
    const err = (await resolve<Q, string[]>(
      [
        src("graph", async () => {
          throw new SourceUnavailable("not covered", true);
        }),
        src("oracle", async () => {
          throw new SourceUnavailable("envelop oracle 404", true);
        }),
        src("chain", async () => ({ data: [] }), false),
      ],
      { id: 1 },
    ).then(
      () => undefined,
      (e: unknown) => e as NoSourceAnswered,
    ))!;
    expect(err.notFound).toBe(true);
    expect(err.degraded.map((d) => d.deterministic)).toEqual([true, true, undefined]);
  });
});
