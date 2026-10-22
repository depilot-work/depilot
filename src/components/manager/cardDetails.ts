import { useCallback, useState } from "react";

// Per-card "details" override on the manager page (task_185).
//
// The Lite/Advanced mode is global (ModeProvider) and stays the default for every position card. A
// click on a card's top row flips THAT card against the global mode, so a long list can be worked
// through without scrolling back up to the switch. The override is a set of salts whose state is the
// opposite of the global one: symmetric (in Advanced a click collapses), not persisted, and dropped
// whenever the global mode or the manager changes.

/** Whether the card with this salt shows its details. */
export function isExpanded(salt: string, flipped: ReadonlySet<string>, advanced: boolean): boolean {
  return flipped.has(salt) ? !advanced : advanced;
}

/** A new set with `salt` toggled. Never mutates the input — it lives in React state. */
export function toggleFlip(flipped: ReadonlySet<string>, salt: string): Set<string> {
  const next = new Set(flipped);
  if (next.has(salt)) next.delete(salt);
  else next.add(salt);
  return next;
}

/** True when every card is effectively expanded — the "Collapse all" case. */
export function allExpanded(salts: readonly string[], flipped: ReadonlySet<string>, advanced: boolean): boolean {
  return salts.length > 0 && salts.every((s) => isExpanded(s, flipped, advanced));
}

/** The flip set that brings every card to `expanded`, leaving the global mode alone. */
export function flipsForAll(salts: readonly string[], advanced: boolean, expanded: boolean): Set<string> {
  return expanded === advanced ? new Set() : new Set(salts);
}

/** Elements inside the top row whose own click must not toggle the card. */
export const NO_TOGGLE_SELECTOR = "button,a,input,select,summary,label,[role=button],[data-no-toggle]";

/**
 * Whether a click on the top row should toggle the card: not when it landed on (or inside) a control
 * of the row, and not when it ended a text selection (copying an amount must not fold the card).
 */
export function rowClickToggles(target: EventTarget | null, row: Element, selection: string | undefined): boolean {
  if (selection && selection.trim() !== "") return false;
  if (!(target instanceof Element)) return true;
  const hit = target.closest(NO_TOGGLE_SELECTOR);
  return !(hit && row.contains(hit));
}

const NO_FLIPS: ReadonlySet<string> = new Set();

/**
 * The page's flip set, scoped. `scope` names what the set was made under — the global mode and the
 * manager. When it changes, the set reads as empty in that same render and is dropped before commit:
 * no effect, no flash of the old state, nothing left over from the previous mode or manager.
 */
export function useDetailFlips(scope: string) {
  const [state, setState] = useState<{ scope: string; set: ReadonlySet<string> }>(() => ({ scope, set: NO_FLIPS }));
  // Reading a stale set as empty is not enough on its own: switching Lite → Advanced → Lite would
  // bring the old tag back into match and resurrect the flips. So the stale set is also dropped —
  // React's "adjust state while rendering" pattern, which re-renders this component before commit.
  if (state.scope !== scope) setState({ scope, set: NO_FLIPS });
  const flipped = state.scope === scope ? state.set : NO_FLIPS;
  const toggle = useCallback(
    (salt: string) => setState((s) => ({ scope, set: toggleFlip(s.scope === scope ? s.set : NO_FLIPS, salt) })),
    [scope],
  );
  const setAll = useCallback((set: ReadonlySet<string>) => setState({ scope, set }), [scope]);
  return { flipped, toggle, setAll };
}
