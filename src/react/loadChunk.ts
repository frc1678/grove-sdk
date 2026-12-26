import { appSaysUnsaved, leaveQuietly } from "./unloadPrompt";
import { runningEntry, servedEntry } from "./updateNotice";

// Loading a part of the app that is in a file of its own, and what to do
// when the file does not come. Two things go wrong and look the same from
// here: the network dropped for a moment, or the file is gone because a
// deploy replaced the build this tab runs. (Static hosting answers a missing
// file with the app's page and a 200, which the browser refuses as a script.)
//
// So: ask again a few times, unless the server is seen handing out another
// build, in which case the file is not coming back. If the server answers
// and the file still does not load, reload the page once, which gets the
// build being served now. If nothing answers, never reload: what is on the
// screen is all there is.
//
// The reload is also what makes this work in a browser that remembers a
// failed import and refuses it from then on without asking the network. The
// module standard allows that; there, asking again cannot help, and the page
// that comes back after the reload starts with nothing remembered.
//
// A reload would lose what someone has typed, so with typed text on the
// screen, or an editor with unsaved changes, the person decides. And it happens once: see claimReload.

export type ChunkTrouble =
  // Nothing answers.
  | "offline"
  // The server has a newer build, and reloading would lose unsaved work or
  // has already been tried.
  | "updated"
  // The server answers with this same build and the file will not load.
  | "stuck";

export class ChunkLoadError extends Error {
  readonly trouble: ChunkTrouble;
  constructor(trouble: ChunkTrouble, cause: unknown) {
    super(`A part of the app did not load (${trouble}): ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = "ChunkLoadError";
    this.trouble = trouble;
  }
}

export type LoadChunkOptions = {
  /**
   * A screen nobody stands at (a TV, a kiosk): keeps trying for as long as
   * it takes and reloads by itself, about once a minute, instead of
   * rejecting. Unsaved work does not hold it back.
   */
  unattended?: boolean;
  /** Called with what is wrong while `unattended` keeps trying. */
  onTrouble?: (trouble: ChunkTrouble) => void;
  /** Stops the retries, and any reload, once the part is no longer wanted. */
  signal?: AbortSignal;
};

export const CHUNK_RETRY_DELAYS_MS = [500, 1_500, 4_000];
export const CHUNK_OFFLINE_RETRY_MS = 15_000;
export const CHUNK_UNATTENDED_RELOAD_MS = 60_000;
// How long one reload for a part counts as "already tried".
export const CHUNK_RELOAD_GUARD_MS = 10 * 60_000;

// What each browser says when a script or stylesheet does not come (Chrome
// and Firefox; Safari, twice; Vite, for a stylesheet). Any other error was
// thrown by the part itself, which no retry mends.
const NOT_LOADED = /dynamically imported module|importing a module script failed|valid javascript mime type|preload css/i;

const RELOADS_KEY = "grove.chunkReloads";

type Reloads = Record<string, number>;

/** @internal The page itself, replaced in tests. */
export const page = {
  reload: () => leaveQuietly(() => window.location.reload()),
};

// Which part failed, in which build. The text of `load` holds the name of
// the file it imports. Kept per part because one page may load several: one
// that loads must not clear the way for another that never will.
function reloadKey(load: () => unknown): string {
  let hash = 0;
  for (const char of `${runningEntry() ?? ""} ${String(load)}`) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0;
  return String(hash);
}

// Takes this tab's one reload for a part. False when it was taken a short
// while ago, and also where that cannot be remembered: one reload too few is
// a button to press, and one too many is a page that never stops reloading.
function claimReload(key: string): boolean {
  try {
    const reloads = JSON.parse(sessionStorage.getItem(RELOADS_KEY) ?? "{}") as Reloads;
    if (Date.now() - (reloads[key] ?? -Infinity) < CHUNK_RELOAD_GUARD_MS) return false;
    sessionStorage.setItem(RELOADS_KEY, JSON.stringify({ ...reloads, [key]: Date.now() }));
    return true;
  } catch {
    return false;
  }
}

// Fields someone has typed in. The value alone does not say: a form opens
// filled in with what is already saved.
const typedIn = new Set<Element>();
if (typeof document !== "undefined") {
  document.addEventListener(
    "input",
    (event) => {
      if (event.target instanceof Element) typedIn.add(event.target);
    },
    { capture: true, passive: true },
  );
}

const NOT_TEXT = new Set(["checkbox", "radio", "range", "color", "button", "submit", "reset", "hidden"]);

/** Whether text someone typed is still on the screen, which a reload would lose. */
export function hasTypedText(): boolean {
  for (const element of typedIn) {
    if (!element.isConnected) {
      typedIn.delete(element);
      continue;
    }
    if (element instanceof HTMLInputElement) {
      if (!NOT_TEXT.has(element.type) && element.value !== "") return true;
    } else if (element instanceof HTMLTextAreaElement) {
      if (element.value !== "") return true;
    } else if ((element.textContent ?? "").trim() !== "" && !(element instanceof HTMLSelectElement)) {
      return true;
    }
  }
  return false;
}

/** Resolves after `ms`, or sooner if the browser comes back online or `signal` aborts. */
export function untilOnline(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener("online", done);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    window.addEventListener("online", done);
    signal?.addEventListener("abort", done);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function whatIsServed(): Promise<"nothing" | "this" | "another"> {
  try {
    const served = await servedEntry();
    return served === null || served === runningEntry() ? "this" : "another";
  } catch {
    return "nothing";
  }
}

// The browser may have stored the page it was given in the file's place, and
// would hand that to the next import. Where the error names the file (Chrome
// and Firefox), fetch it past that copy, which replaces it.
async function forgetStored(error: unknown): Promise<void> {
  const url = /https?:\/\/\S+?\.(?:js|css)/.exec(String(error))?.[0];
  if (url === undefined || !url.startsWith(`${window.location.origin}/`)) return;
  await fetch(url, { cache: "reload" }).catch(() => undefined);
}

const never = () => new Promise<never>(() => undefined);

/**
 * `import()` that copes with the file not coming:
 *
 *   const { exportPdf } = await loadChunk(() => import("./export-pdf"));
 *
 * Retries, then reloads the page once, then rejects with a ChunkLoadError
 * that says what is wrong. While the page is on its way to reloading, or
 * once `signal` has aborted, it never settles. An error thrown by the part's
 * own code is passed on as it is. For a component, use groveLazy.
 */
export async function loadChunk<Part>(load: () => Promise<Part>, options: LoadChunkOptions = {}): Promise<Part> {
  const { unattended = false, onTrouble, signal } = options;
  for (;;) {
    let failure: unknown;
    let served: Awaited<ReturnType<typeof whatIsServed>> = "nothing";
    for (const delay of [0, ...CHUNK_RETRY_DELAYS_MS]) {
      if (delay > 0) await sleep(delay);
      if (signal?.aborted) return never();
      try {
        return await load();
      } catch (error) {
        if (!NOT_LOADED.test(String(error))) throw error;
        failure = error;
      }
      served = await whatIsServed();
      if (served === "another") break;
      if (served === "this") await forgetStored(failure);
    }
    if (signal?.aborted) return never();

    // Typed text last: appSaysUnsaved waits for a token refresh, and someone may
    // type meanwhile. Nothing is awaited between here and the reload.
    const mayReload = served !== "nothing" && (unattended || (!(await appSaysUnsaved()) && !hasTypedText()));
    if (signal?.aborted) return never();
    if (mayReload && claimReload(reloadKey(load))) {
      page.reload();
      return never();
    }
    const trouble: ChunkTrouble = served === "nothing" ? "offline" : served === "another" ? "updated" : "stuck";
    if (!unattended) throw new ChunkLoadError(trouble, failure);

    onTrouble?.(trouble);
    if (trouble === "offline") {
      await untilOnline(CHUNK_OFFLINE_RETRY_MS, signal);
      continue;
    }
    await sleep(CHUNK_UNATTENDED_RELOAD_MS);
    if (signal?.aborted) return never();
    // Only into a server that answers: a reload into nothing is an error page.
    if ((await whatIsServed()) === "nothing") continue;
    page.reload();
    return never();
  }
}
