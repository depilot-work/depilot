"use client";

import { InfoHint } from "@/components/ui/InfoHint";
import { POSITION_HINTS } from "@/components/manager/positionHints";
import type { ManagerResult as Result } from "@/lib/data/managerResult";

// The manager's result against what was put in, and what it is made of (task_300). Every row or one
// line saying why not — see `managerResult`.

// Whole cents, never "$2.22k": the rows are meant to be added up by whoever reads them, and a rounded
// thousand does not add up to anything.
const usd = (n: number) => `$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// No "+" for a positive amount, "−" for a negative one: more withdrawn than deposited (task_325).
const plain = (n: number) => `${n < 0 ? "−" : ""}${usd(n)}`;
const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${usd(n)}`;
const tone = (n: number) => (n < 0 ? "text-warn" : n > 0 ? "text-accent" : "text-tx2");

function Row({ label, value, hint, level = 0, strong, testId }: { label: string; value: string; hint?: string; level?: 0 | 1 | 2; strong?: boolean; testId: string }) {
  return (
    <div className={`flex items-baseline justify-between gap-4 py-1 ${level === 1 ? "pl-4" : level === 2 ? "pl-8" : ""}`} data-testid={testId}>
      <span className={`flex items-center gap-1.5 ${strong ? "font-semibold text-tx" : level ? "text-tx3" : "text-tx2"}`}>
        {level ? <span aria-hidden="true">·</span> : null}
        {label}
        {hint && <InfoHint label={label} text={hint} />}
      </span>
      <span className={`num tabular-nums ${strong ? "font-display text-[16px] font-semibold" : ""}`}>{value}</span>
    </div>
  );
}

export function ManagerResult({ result }: { result: Result }) {
  if (result.state === "empty") return null;
  return (
    <section className="card p-4" data-testid="manager-result" data-state={result.state}>
      <div className="mb-2 flex items-center gap-1.5">
        <h2 className="font-display text-[15px] font-semibold">Result</h2>
        <InfoHint label="Result" text={POSITION_HINTS.result} />
      </div>
      {result.state === "loading" && <div className="text-[12px] text-tx3">Loading…</div>}
      {result.state === "unavailable" && (
        <div className="text-[12px] text-tx3" data-testid="manager-result-reason">
          Not available: {result.reason}.
        </div>
      )}
      {result.state === "ready" && (
        <div className="max-w-[560px] text-[12.5px]">
          <Row testId="result-invested" label="Deposited, at the price of each deposit" value={plain(result.rows.invested)} hint={POSITION_HINTS.resultInvested} />
          {/* Not the hero's "Total value managed": that one leaves unclaimed fees out, and they are the owner's money too. */}
          <Row testId="result-now" label="Worth now, unclaimed fees included" value={usd(result.rows.now)} hint={POSITION_HINTS.resultNow} />
          <div className="my-1 border-t border-line" />
          <Row
            testId="result-total"
            label="Total"
            strong
            value={signed(result.rows.result)}
          />
          <Row testId="result-market" level={1} label="Market — what the deposits did by themselves" value={signed(result.rows.market)} hint={POSITION_HINTS.resultMarket} />
          <Row testId="result-vs-hold" level={1} label="The manager — against holding the deposits" value={signed(result.rows.vsHold)} hint={POSITION_HINTS.vsHold} />
          <Row testId="result-fees" level={2} label="Fees earned" value={`${result.rows.feesLowerBound ? "≥ " : ""}${signed(result.rows.fees)}`} hint={POSITION_HINTS.earned} />
          <Row testId="result-il" level={2} label="Impermanent loss, all positions" value={signed(result.rows.il)} hint={POSITION_HINTS.history} />
          <Row testId="result-other" level={2} label="Swaps into the pair and what those coins did" value={signed(result.rows.other)} hint={POSITION_HINTS.resultOther} />
          <div className={`mt-2 text-[11px] ${tone(result.rows.result)}`}>
            {result.rows.result < 0 ? "Behind" : "Ahead of"} what was put in by {usd(result.rows.result)} · excludes gas
          </div>
        </div>
      )}
    </section>
  );
}
