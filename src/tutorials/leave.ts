import { hasUnsavedWarning, leaveQuietly, suppressUnloadPrompts } from "../react/unloadPrompt";
import type { Sandbox } from "../sandbox";

// Ending a tutorial. The page is loaded again while the sandbox is still
// open, rather than the sandbox closed under the page: what someone began in
// practice can outlive the tutorial (a toast's Undo, a save on a timer, a
// dialog still open), and a closed sandbox would send it for real. Nothing on
// the page can tell those from a real change; a new page has none of them.

// How long to wait for saves still on their way, and for the server.
export const LEAVE_MS = 6000;

// After asking for the new page, how long this one may still be here because
// it is on its way. Longer, and the page is not leaving after all.
export const GONE_MS = 15_000;

// How long a page nobody can use stays up so that the app's own "not saved"
// can be read: as long as sonner shows one.
export const REFUSED_MS = 4000;

export const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

// No "Leave site?" at the end of a tutorial: all that is on the page is
// practice, and Cancel would leave someone half out of it. reloadPage says so;
// this is for an editor with a listener of its own. Here, as this file loads:
// Chrome runs these listeners in the order they were added, so ours has to be
// there before the editor's.
suppressUnloadPrompts();

export const reloadPage = () => leaveQuietly(() => window.location.reload());

// Would the page come back from the server? navigator.onLine is no guide: it
// is true on a network that leads nowhere.
export async function pageAnswers(): Promise<boolean> {
  try {
    const response = await fetch(window.location.href, { cache: "no-store", signal: AbortSignal.timeout(LEAVE_MS) });
    return response.ok;
  } catch {
    return false;
  }
}

// Would it come back without one? Only if a service worker is serving this
// page and has it on the device (groveAppShell keeps it under the scope's own
// address, other workers under index.html). Otherwise a reload with no connection ends at the browser's
// error page.
export async function pageIsKept(): Promise<boolean> {
  try {
    const workers = navigator.serviceWorker;
    if (!workers?.controller) return false;
    const registration = await workers.getRegistration();
    if (registration === undefined) return false;
    const { scope } = registration;
    return ((await caches.match(scope)) ?? (await caches.match(new URL("index.html", scope), { ignoreSearch: true }))) !== undefined;
  } catch {
    return false;
  }
}

export async function untilSaved(busy: () => boolean): Promise<boolean> {
  const until = Date.now() + LEAVE_MS;
  while (busy() && Date.now() < until) await pause(50);
  return !busy();
}

// The runner went away in the middle of a tutorial (signed out, or the app
// took it off the page), and the amber frame with it. The page takes no input
// until it is loaded again, so nobody works in practice without being told.
export async function leaveUnmounted(sandbox: Sandbox, reload: () => void): Promise<void> {
  document.body.inert = true;
  await untilSaved(() => sandbox.saving());
  // There is no card to say it on, and nobody can use this page.
  if (sandbox.refused) await pause(REFUSED_MS);
  sandbox.refused = false;
  if ((await pageAnswers()) || (await pageIsKept())) {
    reload();
    await pause(GONE_MS);
  }
  // No page to go to: better one that works than an error page.
  sandbox.exit();
  document.body.inert = false;
}

// Is there something unsaved on this page? Yes if the app says so, or if what
// someone typed is still in its field, which may be saved already. (An app
// that says so with a listener of its own is asked with appSaysUnsaved.)
export class Typed {
  private readonly fields = new Set<HTMLElement>();
  listen(): () => void {
    const note = (event: Event) => {
      const field = event.target;
      if (field instanceof HTMLElement && !field.matches("[type=search],[type=checkbox],[type=radio],[role=searchbox]")) this.fields.add(field);
    };
    document.addEventListener("input", note, true);
    return () => document.removeEventListener("input", note, true);
  }
  left(): boolean {
    if (hasUnsavedWarning()) return true;
    for (const field of this.fields) {
      if (!field.isConnected) this.fields.delete(field);
      else if (((field as HTMLInputElement).value ?? field.textContent ?? "").trim() !== "") return true;
    }
    return false;
  }
}
