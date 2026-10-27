// When gtm.js is fetched (task_178). `@next/third-parties`' <GoogleTagManager> loads it `afterInteractive`,
// which in the app dir is a `<link rel=preload>` in the SSR HTML: 121 KiB at High priority before the
// first paint, the largest single item Lighthouse's mobile LCP counted. Analytics does not need it that
// early — track() only pushes to `window.dataLayer`, and GTM replays the queue when it arrives.
//
// So: after the page has painted (see `afterPaint`), or on the first interaction, whichever comes first.
// A visit tagged for a campaign (utm_* / click ids) loads at once: its first hit must carry the landing
// URL, and an early client-side navigation would otherwise send the first page_view with the next
// page's URL.

const CAMPAIGN = /[?&](utm_[a-z]+|gclid|gbraid|wbraid|fbclid|msclkid)=/i;
const INTERACTIONS = ["pointerdown", "keydown", "touchstart", "scroll"] as const;
// Hard ceiling from navigation start: a background tab never paints and never fires rAF, and a page with
// no contentful element never reports an LCP. Above the slowest first paint seen on the PSI host (2.4 s).
const PAINT_CAP_MS = 5_000;

export const gtmScriptUrl = (gtmId: string) => `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(gtmId)}`;

/** The dataLayer bootstrap GTM expects before its script; inline in the HTML so it precedes any track(). */
export const gtmInitSnippet = () =>
  "(function(w,l){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});})(window,'dataLayer');";

/**
 * Runs `cb` once, at the first idle moment after the page has painted. Returns a cleanup.
 *
 * Not `load`: on the PSI host `load` (~0.4 s) can come well BEFORE the first paint (1.3–2.4 s), and a
 * request started even a few ms before the observed LCP is counted into the simulated one — gtm.js and
 * the /app prefetch fired on `load` + idle took / from 2.4 s to 4.1 s and /agents to 6.9 s (task_178).
 * The first `largest-contentful-paint` entry arrives after the frame is presented, which is exactly what
 * Lighthouse measures. Without LCP support (Safari < 26.2): `load`, then two frames.
 */
export function afterPaint(cb: () => void, win: Window = window): () => void {
  let done = false;
  let idleId: number | undefined;
  let observer: PerformanceObserver | undefined;
  const fire = () => {
    if (done) return;
    done = true;
    idleId = undefined; // this IS the idle callback (or the cap): nothing left to cancel
    cleanup();
    cb();
  };
  const idle = () => {
    if (done || idleId !== undefined) return;
    idleId = win.requestIdleCallback ? win.requestIdleCallback(fire, { timeout: 2000 }) : win.setTimeout(fire, 1);
  };
  const twoFrames = () => win.requestAnimationFrame(() => win.requestAnimationFrame(idle));
  const cap = win.setTimeout(fire, Math.max(0, PAINT_CAP_MS - win.performance.now()));
  function cleanup() {
    win.clearTimeout(cap);
    observer?.disconnect();
    win.removeEventListener("load", twoFrames);
    if (idleId !== undefined) (win.cancelIdleCallback ?? win.clearTimeout)(idleId);
  }

  const PO = (win as Window & { PerformanceObserver?: typeof PerformanceObserver }).PerformanceObserver;
  if (PO?.supportedEntryTypes?.includes("largest-contentful-paint")) {
    observer = new PO((list) => {
      if (list.getEntries().length) idle();
    });
    observer.observe({ type: "largest-contentful-paint", buffered: true });
  } else if (win.document.readyState === "complete") twoFrames();
  else win.addEventListener("load", twoFrames, { once: true });
  return () => {
    done = true;
    cleanup();
  };
}

/** Schedules the one gtm.js insertion; returns a cleanup for the listeners it left behind. */
export function scheduleGtm(src: string, win: Window = window): () => void {
  const doc = win.document;
  let done = false;
  const opts: AddEventListenerOptions = { passive: true, capture: true };
  const campaign = CAMPAIGN.test(win.location.search);

  const cleanup = () => {
    for (const e of INTERACTIONS) win.removeEventListener(e, load, opts);
    cancelPaint?.();
  };
  function load() {
    if (done) return;
    done = true;
    cleanup();
    if (doc.querySelector(`script[src="${src}"]`)) return;
    const s = doc.createElement("script");
    s.async = true;
    s.src = src;
    doc.head.appendChild(s);
  }

  // afterPaint never calls back synchronously, so `load` cannot run before this is assigned.
  const cancelPaint = campaign ? undefined : afterPaint(load, win);
  if (campaign) {
    load();
    return cleanup;
  }
  for (const e of INTERACTIONS) win.addEventListener(e, load, opts);
  return cleanup;
}
