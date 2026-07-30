import { InfoHint, type HintAlign } from "@/components/ui/InfoHint";

// The panel every chart sits in. Same shell as the existing Composition / Price range sub-panels on
// the position card, so a chart added to that grid is visually indistinguishable from what is already
// there.
//
// It carries three rules that are easy to lose if each chart implements its own container:
//
//  · `empty` renders instead of the plot, never alongside it. On chains without a V4 subgraph the
//    honest answer is a sentence; fourteen zero-height bars would read as "this pool earned nothing"
//    when the truth is "we did not look".
//  · `role="img"` + `ariaLabel` on the plot wrapper, with the sentence built by lib/charts/aria.ts.
//    Without the role, a screen reader walks a pile of unlabelled divs; with it, the chart is one
//    object with one finding.
//  · `data-chart-plot` marks exactly the data-driven interior, which the visual-regression suite
//    masks. Live prices and amounts move between runs, so an unmasked plot would flake every
//    snapshot; masking the interior (rather than the panel) keeps the box's position and size under
//    regression while letting its contents vary. The chart fixture gallery is what covers the
//    interiors — see e2e/visual.spec.ts.
export function ChartFrame({
  title,
  hint,
  hintAlign,
  aside,
  ariaLabel,
  empty,
  srTable,
  children,
}: {
  title: string;
  hint?: string;
  hintAlign?: HintAlign;
  /** Right-aligned slot on the title row, for the one or two direct labels (max, last). */
  aside?: React.ReactNode;
  /** The chart's finding as a sentence — from lib/charts/aria.ts. */
  ariaLabel: string;
  /** When set, this sentence replaces the plot entirely. */
  empty?: string;
  /** Screen-reader-only table of the underlying values, for series a sentence cannot carry. */
  srTable?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="rounded-[12px] border border-line bg-bg px-4 py-3.5">
      <div className="mb-3.5 flex items-center justify-between gap-3">
        <span className="flex items-center gap-1.5 text-[11px] text-tx3">
          {title}
          {hint && <InfoHint label={title} text={hint} align={hintAlign} />}
        </span>
        {aside && <span className="flex items-center gap-3 text-[10.5px] text-tx3">{aside}</span>}
      </div>
      {empty !== undefined ? (
        <div className="text-[11.5px] text-tx3">{empty}</div>
      ) : (
        <>
          <div data-chart-plot role="img" aria-label={ariaLabel}>
            {children}
          </div>
          {srTable}
        </>
      )}
    </div>
  );
}
