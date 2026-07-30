// The chart palette, and the record of it having been checked rather than eyeballed.
//
// Every value here is an existing product token from tailwind.config.ts. Data marks carry these as
// inline `style` hexes rather than Tailwind classes, following PositionCard's existing marker: an
// inline style is immune to the content-scan purge, and it keeps the validated palette in one
// greppable module instead of spread across six components as arbitrary class names.
//
// Validated against the real panel surface (`bg #0A0C10` — the inner `bg-bg` panels, not `s1`):
//
//   accent #34E3AC <-> danger #FF7A7A   CVD dE 8.4 (deutan) PASS · normal 31.6 PASS · contrast 11.86/7.75 PASS
//   accent #34E3AC <-> warn   #FFC76B   CVD dE 7.6 (protan) FLOOR (6-8) · normal 20.4 PASS
//   accent #34E3AC <-> tx2    #9AA4B2   CVD dE 11.5 PASS · normal 19.0 PASS · chroma FAIL (expected)
//
// Three things follow from those numbers, and they are the reason this comment exists:
//
//  1. The diverging pair for fees-vs-IL is accent <-> danger, NOT accent <-> warn. accent/warn sits
//     in the 6-8 floor band, which is only legal with mandatory secondary encoding; accent/danger
//     clears the >=8 target outright, and mint (cool) <-> red (warm) reads as genuinely opposite.
//     `warn` stays reserved for its existing status job (out of range) and is not a series hue.
//  2. `secondary` failing the chroma floor is the CORRECT result for a de-emphasis slot — it is not
//     a series colour. Identity is carried by a Swatch plus text, so it never has to be told apart
//     from `primary` by colour alone.
//  3. The lightness-band check FAILS for every brand token (#34E3AC is L=0.817 against a dark-mode
//     band of [0.48, 0.67]). This is a design-system parameter, not a defect: the band belongs to the
//     reference palette's ramps, and these tokens are what the whole product already ships. The
//     checks that actually gate legibility — CVD separation, the normal-vision floor, and contrast
//     against the surface — all pass. Do not "fix" this by inventing off-brand hexes.
export const SERIES = {
  /** The one series hue. Also the emphasised member of a two-slot split. */
  primary: "#34E3AC",
  /** Recessive fill for the non-current members of a single-series set (e.g. past days). */
  primaryMuted: "rgba(52,227,172,0.42)",
  /** De-emphasis slot. Deliberately low-chroma — see note 2 above. */
  secondary: "#9AA4B2",
  /** The negative pole of the one diverging pair. Never a series colour. */
  negative: "#FF7A7A",
  /** Status only: out of range. Never a series colour. */
  status: "#FFC76B",
} as const;

/** The surface charts sit on: the inner `bg-bg` panel. Spacer gaps and mark rings wear this. */
export const SURFACE = "#0A0C10";
/** Unfilled track behind a bar (`s3`). */
export const TRACK = "#1D222C";
/** Gridlines, axes and the diverging zero rule. Solid hairline, one step off the surface. */
export const HAIRLINE = "rgba(255,255,255,0.11)";
/** Area fill under a line: the series hue at ~10%, a wash rather than a block. */
export const AREA_WASH = "rgba(52,227,172,0.10)";
