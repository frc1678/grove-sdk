import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { appSaysUnsaved, leaveQuietly, resetUnloadPromptsForTests, suppressUnloadPrompts, useUnsavedWarning } from "./unloadPrompt";

// One listener for the file: jsdom's window is not replaced between tests.
suppressUnloadPrompts();
beforeEach(() => {
  resetUnloadPromptsForTests();
  // Already added above.
  suppressUnloadPrompts({ addEventListener: () => undefined });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function Editor({ unsaved }: { unsaved: boolean }) {
  useUnsavedWarning(unsaved);
  return null;
}

/** Whether the browser would ask, were the page to go now. */
const leaving = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

/** @convex-dev/auth's listener while a token refresh is in flight. */
const library = (event: Event) => event.preventDefault();

describe("useUnsavedWarning", () => {
  test("asks while on, and not once saved or gone", () => {
    const view = render(<Editor unsaved={false} />);
    expect(leaving()).toBe(false);
    view.rerender(<Editor unsaved />);
    expect(leaving()).toBe(true);
    // Asked and cancelled: asks again.
    expect(leaving()).toBe(true);
    view.rerender(<Editor unsaved={false} />);
    expect(leaving()).toBe(false);
    view.rerender(<Editor unsaved />);
    view.unmount();
    expect(leaving()).toBe(false);
  });

  test("with two editors, asks until neither is unsaved", () => {
    const view = render(<><Editor unsaved={false} /><Editor unsaved /></>);
    expect(leaving()).toBe(true);
    view.rerender(<><Editor unsaved /><Editor unsaved /></>);
    view.rerender(<><Editor unsaved /><Editor unsaved={false} /></>);
    expect(leaving()).toBe(true);
    view.rerender(<><Editor unsaved={false} /><Editor unsaved={false} /></>);
    expect(leaving()).toBe(false);
  });

  test("a token refresh alone never asks, and does not hide the app's own warning", () => {
    window.addEventListener("beforeunload", library);
    const view = render(<Editor unsaved={false} />);
    expect(leaving()).toBe(false);
    view.rerender(<Editor unsaved />);
    expect(leaving()).toBe(true);
    window.removeEventListener("beforeunload", library);
  });
});

describe("leaveQuietly", () => {
  test("does not ask for its own leave, and asks for the next", () => {
    render(<Editor unsaved />);
    const asked: boolean[] = [];
    leaveQuietly(() => asked.push(leaving()));
    expect(asked).toEqual([false]);
    // That one was stopped or went nowhere, and the page is still here.
    expect(leaving()).toBe(true);
  });

  test("a leave that never began is forgotten", () => {
    vi.useFakeTimers();
    render(<Editor unsaved />);
    leaveQuietly(() => undefined);
    vi.advanceTimersByTime(2000);
    expect(leaving()).toBe(true);
  });

  test("so is one whose page came back with Back", () => {
    render(<Editor unsaved />);
    leaveQuietly(() => undefined);
    window.dispatchEvent(new Event("pageshow"));
    expect(leaving()).toBe(true);
  });
});

describe("appSaysUnsaved", () => {
  const locks = (held: () => string[]) =>
    vi.stubGlobal("navigator", { locks: { query: async () => ({ held: held().map((name) => ({ name })) }) } });
  const answer = async () => {
    vi.useFakeTimers();
    const said = appSaysUnsaved();
    await vi.advanceTimersByTimeAsync(20_000);
    return said;
  };

  test("the hook, at once", async () => {
    render(<Editor unsaved />);
    expect(await appSaysUnsaved()).toBe(true);
  });

  test("a listener of the app's own", async () => {
    window.addEventListener("beforeunload", library);
    locks(() => []);
    expect(await answer()).toBe(true);
    window.removeEventListener("beforeunload", library);
    expect(await answer()).toBe(false);
  });

  test("not the library's, for as long as a token refresh takes", async () => {
    let refreshing = true;
    window.addEventListener("beforeunload", library);
    locks(() => (refreshing ? ["__convexAuthRefreshToken"] : []));
    vi.useFakeTimers();
    const said = appSaysUnsaved();
    await vi.advanceTimersByTimeAsync(3000);
    // The lock goes a moment before the listener stops answering.
    refreshing = false;
    await vi.advanceTimersByTimeAsync(100);
    window.removeEventListener("beforeunload", library);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await said).toBe(false);
  });
});
