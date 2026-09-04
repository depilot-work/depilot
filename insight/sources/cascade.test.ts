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
    expect(a.degraded).toEqual([{ source: "graph", reason: "index behind (transient)" }]);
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
