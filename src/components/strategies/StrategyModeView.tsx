"use client";

import type { ReactNode } from "react";
import { ModeProvider, useMode } from "@/mode/ModeProvider";

// Lite/Advanced on /strategies (task_223), the app's own switch and its stored choice (ModeProvider,
// `stablelp.uiMode`): a user who reads managers in Advanced reads strategies in Advanced too.
//
// This puts the mode on a wrapper, and the Lite tiles hide themselves by `group-data-[mode=…]/mode`
// utilities. Only Lite is server-rendered (task_288): crawlers and no-JS readers get every strategy once;
// the Advanced cards come from /api/strategies on the first switch (StrategyAdvancedCard).
export function StrategyModeView({ children }: { children: ReactNode }) {
  return (
    <ModeProvider>
      <ModeScope>{children}</ModeScope>
    </ModeProvider>
  );
}

function ModeScope({ children }: { children: ReactNode }) {
  const { mode } = useMode();
  return (
    <div data-mode={mode} className="group/mode">
      {children}
    </div>
  );
}
