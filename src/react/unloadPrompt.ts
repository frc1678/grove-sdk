import { useEffect } from "react";

// "Leave site?", asked only when the app has said something is unsaved.
//
// Two libraries ask it for reasons nobody can act on. Convex's client asks
// when the page unloads with a request out (turned off with
// `unsavedChangesWarning: false`, CLIENT_OPTIONS), and @convex-dev/auth asks
// whenever a token refresh is in flight, with no option to turn it off. A
// sign-in is exactly such a moment: the Grove's sign-in page sends someone
// back to the app while it refreshes, and the app's guard sends a signed-out
// visitor to sign-in while it does. Inside an iframe (the Onshape panel) the
// prompt blocks the host page, and only "Leave" lets the panel load.
//
// A library's listener cannot be told from an app's, so every other
// `beforeunload` listener is stopped, and an app says it has unsaved work
// with useUnsavedWarning. (Ours is a capture listener on window. In Chrome it
// runs first only if it was added first, so call suppressUnloadPrompts as a
// module loads.)
let installed = false;
let asking = false;
let onPurpose = false;
let forget: ReturnType<typeof setTimeout> | undefined;
const unsaved = new Set<object>();

function stay() {
  clearTimeout(forget);
  onPurpose = false;
}

export function suppressUnloadPrompts(target: Pick<Window, "addEventListener"> | undefined = typeof window === "undefined" ? undefined : window): void {
  if (installed || target === undefined) return;
  installed = true;
  target.addEventListener("beforeunload", (event) => {
    if (asking) return;
    event.stopImmediatePropagation();
    const quiet = onPurpose;
    stay();
    if (quiet || unsaved.size === 0) return;
    event.preventDefault();
    // What browsers went by before preventDefault().
    event.returnValue = true;
  }, { capture: true });
  // Back to a page the browser kept: it did not go for good.
  target.addEventListener("pageshow", stay);
}

/**
 * Has the browser ask before the page is closed, reloaded or left for another
 * site, while `on` is true:
 *
 *   useUnsavedWarning(dirty);
 *
 * Any number of editors can use it at once. It says nothing about moving
 * between the app's own pages, which is the router's (`useBlocker`).
 */
export function useUnsavedWarning(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    suppressUnloadPrompts();
    const editor = {};
    unsaved.add(editor);
    return () => void unsaved.delete(editor);
  }, [on]);
}

/** Whether any useUnsavedWarning is on. */
export const hasUnsavedWarning = () => unsaved.size > 0;

const PURPOSE_MS = 2000;

/**
 * Leaves the page without asking, when the SDK is the one leaving (to
 * sign-in, or for the new page after a tutorial). It counts for that one
 * leave: the browser says it is going (`beforeunload`) at once, whether or
 * not it gets there, and what comes after that asks again.
 */
export function leaveQuietly(go: () => void): void {
  stay();
  onPurpose = true;
  forget = setTimeout(stay, PURPOSE_MS);
  go();
}

const ask = (): boolean => {
  asking = true;
  try {
    return !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  } finally {
    asking = false;
  }
};

// @convex-dev/auth refreshes under this lock, and asks only meanwhile.
async function refreshing(): Promise<boolean> {
  try {
    return (await navigator.locks.query()).held?.some((lock) => lock.name?.startsWith("__convexAuthRefreshToken")) ?? false;
  } catch {
    return false;
  }
}

const ASK_AGAIN_MS = 250;
const ASK_TIMES = 40;

/**
 * Does the app itself say something on the page is unsaved? With
 * useUnsavedWarning, or with a `beforeunload` listener of its own, which is
 * asked here though it can no longer stop the page. The library's listener
 * answers too, so a yes counts only when no token refresh is under way, and
 * twice, as its listener is a moment behind.
 */
export async function appSaysUnsaved(): Promise<boolean> {
  let yes = 0;
  for (let i = 0; i < ASK_TIMES; i++) {
    if (hasUnsavedWarning()) return true;
    if (!ask()) return false;
    yes = (await refreshing()) ? 0 : yes + 1;
    if (yes === 2) return true;
    await new Promise((done) => setTimeout(done, ASK_AGAIN_MS));
  }
  return false;
}

/** @internal For tests. */
export function resetUnloadPromptsForTests(): void {
  installed = false;
  unsaved.clear();
  stay();
}
