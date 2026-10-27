// When gtm.js is fetched (task_178). `@next/third-parties`' <GoogleTagManager> loads it `afterInteractive`,
// which in the app dir is a `<link rel=preload>` in the SSR HTML: 121 KiB at High priority before the
// first paint, the largest single item Lighthouse's mobile LCP counted. Analytics does not need it that
// early — track() only pushes to `window.dataLayer`, and GTM replays the queue when it arrives.
//
// So: after `load` + idle, or on the first interaction, whichever comes first. A visit tagged for a
// campaign (utm_* / click ids) loads at once: its first hit must carry the landing URL, and an early
// client-side navigation would otherwise send the first page_view with the next page's URL.

const CAMPAIGN = /[?&](utm_[a-z]+|gclid|gbraid|wbraid|fbclid|msclkid)=/i;
const INTERACTIONS = ["pointerdown", "keydown", "touchstart", "scroll"] as const;

export const gtmScriptUrl = (gtmId: string) => `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(gtmId)}`;

/** The dataLayer bootstrap GTM expects before its script; inline in the HTML so it precedes any track(). */
export const gtmInitSnippet = () =>
  "(function(w,l){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});})(window,'dataLayer');";

/** Schedules the one gtm.js insertion; returns a cleanup for the listeners it left behind. */
export function scheduleGtm(src: string, win: Window = window): () => void {
  const doc = win.document;
  let done = false;
  let idleId: number | undefined;
  const opts: AddEventListenerOptions = { passive: true, capture: true };

  const cleanup = () => {
    for (const e of INTERACTIONS) win.removeEventListener(e, load, opts);
    win.removeEventListener("load", onLoad);
    if (idleId !== undefined) (win.cancelIdleCallback ?? win.clearTimeout)(idleId);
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
  function onLoad() {
    idleId = win.requestIdleCallback ? win.requestIdleCallback(load, { timeout: 3000 }) : win.setTimeout(load, 1);
  }

  if (CAMPAIGN.test(win.location.search)) {
    load();
    return cleanup;
  }
  for (const e of INTERACTIONS) win.addEventListener(e, load, opts);
  if (doc.readyState === "complete") onLoad();
  else win.addEventListener("load", onLoad, { once: true });
  return cleanup;
}
