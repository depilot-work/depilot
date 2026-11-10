"use client";

import { useEffect } from "react";
import { installGlobalReporting } from "@/lib/report";

// Window-level listeners, mounted once in the root layout rather than per page: a throw outside render
// and an unawaited rejection — most wallet and RPC failures — reach no React boundary at all. Here and
// not in the wallet providers, so the marketing pages report too (task_178 moved those to (app)).
export function GlobalReporting() {
  useEffect(() => {
    installGlobalReporting();
  }, []);
  return null;
}
