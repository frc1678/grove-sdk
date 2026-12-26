import { useEffect } from "react";
import { toast } from "sonner";

// Tells an open tab that a newer build of the app is out, with a Reload
// button. A tab left open across a deploy keeps its old code against the
// new backend, and anything renamed since fails with a bare "Server Error".
// It never reloads by itself: someone may be halfway through typing. The
// button asks first where an editor has unsaved changes (useUnsavedWarning).
//
// Each build's entry script has a content hash in its name, so the page the
// server hands out now names a different script exactly when there is
// something newer. Comparing it to the script this tab runs, rather than to
// the first deployment id the tab heard of, also catches a tab that was old
// from the start: groveAppShell()'s worker opens the app from the copy on
// the device, one deploy late.
//
// Needs the app's <Toaster /> (sonner), which every Grove app mounts.

// How often a visible tab asks. Each ask is one small request through the
// Grove's proxy.
export const UPDATE_CHECK_MS = 5 * 60_000;
// Coming back to a tab asks too, but flicking between tabs doesn't every time.
export const UPDATE_CHECK_GAP_MS = 60_000;

const TOAST_ID = "grove-app-updated";

/** The built entry script a page starts from, or null for a page that has none under `base`. */
export function entryScript(html: string, base: string): string | null {
  for (const [tag] of html.matchAll(/<script\b[^>]*>/gi)) {
    if (!/\btype="module"/i.test(tag)) continue;
    const src = /\bsrc="([^"]+)"/i.exec(tag)?.[1];
    // An error page, the Grove's own page served at this path, and the dev
    // server (which updates its page itself) have no script under assets/.
    if (src !== undefined) return src.startsWith(`${base}assets/`) ? src : null;
  }
  return null;
}

/** The entry script this tab runs; null in dev and on a page that is not a built app. */
export function runningEntry(): string | null {
  return entryScript(document.documentElement.outerHTML, import.meta.env.BASE_URL);
}

/** The entry script the server hands out now. Null when it answers with something else; throws when it does not answer. */
export async function servedEntry(): Promise<string | null> {
  const response = await fetch(import.meta.env.BASE_URL, { cache: "no-store" });
  if (!response.ok) throw new Error(`The app's page answered ${response.status}`);
  return entryScript(await response.text(), import.meta.env.BASE_URL);
}

/** GroveShell calls this; an app that draws its own header can call it itself. */
export function useUpdateNotice(appName: string, enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    const running = runningEntry();
    if (running === null) return;

    let stopped = false;
    let askedAt = -Infinity;
    // The build last offered. Dismissing the toast holds until the next one.
    let offered = running;
    const check = async () => {
      if (document.visibilityState !== "visible" || Date.now() - askedAt < UPDATE_CHECK_GAP_MS) return;
      askedAt = Date.now();
      let current: string | null;
      try {
        current = await servedEntry();
      } catch {
        return; // Offline: ask again next time.
      }
      if (stopped || current === null || current === offered) return;
      offered = current;
      // Rolled back to the build this tab runs: nothing to load.
      if (current === running) {
        toast.dismiss(TOAST_ID);
        return;
      }
      toast(`${appName} was updated`, {
        id: TOAST_ID,
        description: "Reload to keep everything working.",
        duration: Infinity,
        action: { label: "Reload", onClick: () => window.location.reload() },
      });
    };

    void check();
    const onVisible = () => void check();
    document.addEventListener("visibilitychange", onVisible);
    const timer = setInterval(onVisible, UPDATE_CHECK_MS);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(timer);
    };
  }, [appName, enabled]);
}
