"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { ShelfStrategy } from "@/lib/data/thinkTank";
import { useMode } from "@/mode/ModeProvider";
import { StrategyDetails } from "./StrategyDetails";
import { StrategyTile } from "./StrategyTile";

// Advanced cards on /strategies, rendered in the browser (task_288). The server sends only the Lite
// tiles, so the HTML a crawler reads carries each strategy once. The first switch to Advanced fetches the
// shelf from /api/strategies once for every card; the card sits in the tile's own wrapper, so the filters,
// which hide wrappers by their data-*, keep working.

type Loaded = { byId: Map<string, ShelfStrategy>; staleHours: number | undefined } | "error" | null;

const ShelfContext = createContext<Loaded>(null);

export function AdvancedShelfProvider({ children }: { children: ReactNode }) {
  const { mode } = useMode();
  const [loaded, setLoaded] = useState<Loaded>(null);
  const wanted = mode === "advanced";

  useEffect(() => {
    if (!wanted || loaded) return;
    let live = true;
    fetch("/api/strategies")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { strategies: ShelfStrategy[]; staleHours: number | null }) => {
        if (live) setLoaded({ byId: new Map(d.strategies.map((s) => [s.id, s])), staleHours: d.staleHours ?? undefined });
      })
      .catch(() => live && setLoaded("error"));
    return () => {
      live = false;
    };
  }, [wanted, loaded]);

  return <ShelfContext.Provider value={loaded}>{children}</ShelfContext.Provider>;
}

export function StrategyAdvancedCard({ id, href, className = "" }: { id: string; href: string; className?: string }) {
  const { mode } = useMode();
  const loaded = useContext(ShelfContext);
  if (mode !== "advanced") return null;
  const s = loaded && loaded !== "error" ? loaded.byId.get(id) : undefined;
  if (!s) {
    return (
      <div className={`rounded-[16px] border border-line bg-s1 px-4 py-5 text-[12.5px] text-tx2 ${className}`}>
        {loaded === "error" || loaded ? "The full card could not be loaded. Open the strategy for its details." : "Loading…"}
      </div>
    );
  }
  return (
    <StrategyTile s={s} variant="advanced" heading href={href} staleHours={loaded !== "error" ? loaded?.staleHours : undefined} className={className}>
      <StrategyDetails s={s} href={href} />
    </StrategyTile>
  );
}
