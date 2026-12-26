import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const browser = vi.hoisted(() => ({
  init: vi.fn(),
  replayIntegration: vi.fn(() => ({ name: "Replay" })),
  setTag: vi.fn(),
  setUser: vi.fn(),
  getReplay: vi.fn(() => undefined),
  captureFeedback: vi.fn(() => "event-1"),
  captureException: vi.fn(),
}));
vi.mock("./sentryBrowser", () => browser);

const OPTIONS = { dsn: "https://key@sentry.example/1", app: "sim", version: "V03.07", environment: "production" };
const REPORT = { message: "Froze", app: "sim", kind: "bug" as const, url: "https://grove.test/sim/", contextJson: "{}" };

// Each test gets its own copy: the module keeps one Sentry per page.
async function load() {
  vi.resetModules();
  return await import("./sentry");
}

function throwUncaught(message: string) {
  const error = new Error(message);
  window.dispatchEvent(new ErrorEvent("error", { error, message }));
  return error;
}

// Vitest fails the run over an uncaught error unless the page listens for it.
const heard = () => undefined;

beforeEach(() => {
  window.addEventListener("error", heard);
  vi.useFakeTimers();
  vi.clearAllMocks();
});
afterEach(() => {
  window.removeEventListener("error", heard);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("initGroveSentry", () => {
  test("leaves the page alone while it settles, then starts with the user already known", async () => {
    const { initGroveSentry, setGroveSentryUser, SENTRY_START_DELAY_MS } = await load();
    setGroveSentryUser({ id: "u1", role: "student" });
    initGroveSentry(OPTIONS);
    await vi.advanceTimersByTimeAsync(SENTRY_START_DELAY_MS - 1);
    expect(browser.init).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(browser.init).toHaveBeenCalledOnce());
    expect(browser.init.mock.calls[0]![0]).toMatchObject({ dsn: OPTIONS.dsn, release: "sim@V03.07" });
    expect(browser.setUser).toHaveBeenCalledWith({ id: "u1" });
  });

  test("waits for an idle moment where the browser can say so", async () => {
    let whenIdle: (() => void) | undefined;
    vi.stubGlobal("requestIdleCallback", vi.fn((callback: () => void) => (whenIdle = callback)));
    const { initGroveSentry, SENTRY_START_DELAY_MS } = await load();
    initGroveSentry(OPTIONS);
    await vi.advanceTimersByTimeAsync(SENTRY_START_DELAY_MS * 3);
    expect(browser.init).not.toHaveBeenCalled();
    whenIdle!();
    await vi.waitFor(() => expect(browser.init).toHaveBeenCalledOnce());
  });

  test("an uncaught error from before the DSN arrived is sent, and starts it at once", async () => {
    const { initGroveSentry } = await load();
    const error = throwUncaught("first render");
    initGroveSentry(OPTIONS);
    await vi.waitFor(() => expect(browser.captureException).toHaveBeenCalledOnce());
    expect(browser.captureException.mock.calls[0]![0]).toBe(error);
  });

  test("an uncaught error during the wait is sent once, and ends the wait", async () => {
    const { initGroveSentry, SENTRY_START_DELAY_MS } = await load();
    initGroveSentry(OPTIONS);
    throwUncaught("while settling");
    await vi.waitFor(() => expect(browser.captureException).toHaveBeenCalledOnce());
    // Sentry's own listener has the ones after it started.
    throwUncaught("later");
    await vi.advanceTimersByTimeAsync(SENTRY_START_DELAY_MS * 2);
    expect(browser.captureException).toHaveBeenCalledOnce();
    expect(browser.init).toHaveBeenCalledOnce();
  });
});

describe("captureGroveFeedback", () => {
  test("a report sent during the wait still reaches Sentry", async () => {
    const { initGroveSentry, captureGroveFeedback } = await load();
    initGroveSentry(OPTIONS);
    expect(await captureGroveFeedback(REPORT)).toBe("event-1");
  });

  test("without a DSN nothing is loaded", async () => {
    const { captureGroveFeedback } = await load();
    expect(await captureGroveFeedback(REPORT)).toBeUndefined();
    expect(browser.init).not.toHaveBeenCalled();
  });
});
