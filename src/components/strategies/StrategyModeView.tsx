"use client";

import type { ReactNode } from "react";
import { ModeProvider, useMode } from "@/mode/ModeProvider";

// Lite/Advanced on /strategies (task_223), the app's own switch and its stored choice (ModeProvider,
// `stablelp.uiMode`): a user who reads managers in Advanced reads strategies in Advanced too.
//
// Both depths of every tile are server-rendered; this only puts the mode on a wrapper, and the tiles
// show or hide themselves by `group-data-[mode=…]/mode` utilities. So crawlers and no-JS readers get
// the whole page (Lite visible), and switching costs no round trip.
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
