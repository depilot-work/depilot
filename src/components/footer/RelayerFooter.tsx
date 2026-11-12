"use client";

import { useEffect, useState } from "react";
import { CopyButton } from "@/components/CopyButton";
import {
  fmtRelayerBalance,
  parseRelayerSnapshot,
  RELAYER_CHAINS,
  type RelayerSnapshot,
  type RelayerStatus,
} from "@/lib/data/relayer";

// "Relayer" in the site footer (task_250): the address that pays the gas for managers created on an
// agent's behalf, and how much of it is left per network.
//
// The data is ONE same-origin GET, /api/relayer, which the server answers from insight's snapshot — the
// browser never asks a chain (task_235). It is fetched after paint rather than rendered into the HTML:
// the footer sits in the root layout, and a fetch there would make every static page ISR (see the
// route). Until the answer, and when there is none, every value reads "—".

export const RELAYER_URL = "/api/relayer";
const CLIENT_TIMEOUT_MS = 5_000;

export type RelayerState = { kind: "loading" } | { kind: "ready"; snapshot: RelayerSnapshot } | { kind: "error" };

export function useRelayerSnapshot(): RelayerState {
  const [state, setState] = useState<RelayerState>({ kind: "loading" });
  useEffect(() => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), CLIENT_TIMEOUT_MS);
    fetch(RELAYER_URL, { headers: { accept: "application/json" }, signal: ac.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        const snapshot = parseRelayerSnapshot(body);
        setState(snapshot ? { kind: "ready", snapshot } : { kind: "error" });
      })
      .catch(() => setState({ kind: "error" }))
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, []);
  return state;
}

const STATUS_CLASS: Record<RelayerStatus, string> = {
  ok: "text-accent",
  low: "text-warn",
  empty: "text-danger",
  paused: "text-warn",
  unavailable: "text-tx3",
};

function creations(n: number): string {
  return `≈${n} manager creation${n === 1 ? "" : "s"}`;
}

export function RelayerView({ state }: { state: RelayerState }) {
  const snapshot = state.kind === "ready" ? state.snapshot : undefined;
  return (
    <section aria-labelledby="footer-relayer" className="min-w-0">
      <h2 id="footer-relayer" className="text-[11px] font-bold uppercase tracking-[.12em] text-tx3">
        Relayer
      </h2>
      <p className="mt-2 text-[12px] leading-relaxed text-tx3">
        Gas for agents&apos; manager creations. Native ETH only, on these networks — check the whole address.
      </p>
      <div className="mt-2.5 flex min-w-0 items-center gap-2 text-[12px]">
        {snapshot ? (
          <>
            <span className="num min-w-0 break-all text-tx2">{snapshot.address}</span>
            <CopyButton value={snapshot.address} title="Copy the relayer address" className="flex-none" />
          </>
        ) : (
          <span className="text-tx3">—</span>
        )}
      </div>
      <ul className="mt-2 space-y-1.5">
        {RELAYER_CHAINS.map(({ chainId, name }) => {
          const c = snapshot?.chains.find((x) => x.chainId === chainId);
          return (
            <li key={chainId} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]">
              <span className="w-[76px] flex-none text-tx2">{name}</span>
              {c ? (
                <>
                  <span className="num text-tx2">{c.balance ? `${fmtRelayerBalance(c.balance)} ${c.symbol}` : "—"}</span>
                  <span className="text-tx3">{c.capacity !== null ? creations(c.capacity) : "—"}</span>
                  <span className={STATUS_CLASS[c.status]}>{c.status}</span>
                </>
              ) : (
                <span className="text-tx3">—</span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function RelayerFooter() {
  return <RelayerView state={useRelayerSnapshot()} />;
}
