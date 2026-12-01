// No "Leave site?" prompts in a Grove app. Convex's client asks when the
// page unloads with a request out (turned off with `unsavedChangesWarning:
// false`, CLIENT_OPTIONS), and @convex-dev/auth asks on its own whenever a
// token refresh is in flight, with no option to turn it off. A sign-in is
// exactly such a moment: the Grove's sign-in page sends someone back to the
// app while it refreshes, and the app's guard sends a signed-out visitor to
// sign-in while it does. Inside an iframe (the Onshape panel) the prompt
// blocks the host page, and only "Leave" lets the panel load.
//
// A capture listener on window runs before the bubble listeners the
// libraries add, and stopping the event there keeps theirs from running.
// Nothing a Grove app keeps is lost to a closed tab that a prompt would
// have saved.
let installed = false;

export function suppressUnloadPrompts(target: Pick<Window, "addEventListener"> | undefined = typeof window === "undefined" ? undefined : window): void {
  if (installed || target === undefined) return;
  installed = true;
  target.addEventListener("beforeunload", (event) => event.stopImmediatePropagation(), { capture: true });
}

/** @internal For tests. */
export function resetUnloadPromptsForTests(): void {
  installed = false;
}
