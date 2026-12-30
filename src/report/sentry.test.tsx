import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TutorialModeError } from "../sandbox/client";

const browser = vi.hoisted(() => ({
  init: vi.fn(),
  replayIntegration: vi.fn((_options: { beforeErrorSampling: (event: unknown) => boolean }) => ({ name: "Replay" })),
  browserTracingIntegration: vi.fn(() => ({ name: "BrowserTracing" })),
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

describe("what is sent", () => {
  async function started() {
    const sentry = await load();
    sentry.initGroveSentry(OPTIONS);
    throwUncaught("start now");
    await vi.waitFor(() => expect(browser.init).toHaveBeenCalledOnce());
    return sentry;
  }

  test("a write refused in tutorial mode sends no replay; any other error does", async () => {
    await started();
    const { beforeErrorSampling } = browser.replayIntegration.mock.calls[0]![0];
    const event = (type: string) => ({ exception: { values: [{ type, value: "…" }] } });
    expect(beforeErrorSampling(event(new TutorialModeError().name))).toBe(false);
    expect(beforeErrorSampling(event("TypeError"))).toBe(true);
    expect(beforeErrorSampling({ message: "no exception" })).toBe(true);
  });

  test("no IP address, cookies or query strings", async () => {
    await started();
    expect(browser.init.mock.calls[0]![0]).toMatchObject({
      dataCollection: { userInfo: false, cookies: false, urlQueryParams: false },
    });
  });

  test("a page load's address goes without its query string", async () => {
    await started();
    const { beforeSendTransaction } = browser.init.mock.calls[0]![0] as {
      beforeSendTransaction: (event: { request: { url: string } }) => { request: { url: string } };
    };
    expect(beforeSendTransaction({ request: { url: "https://grove.test/sim/?code=abc#x" } }).request.url).toBe(
      "https://grove.test/sim/",
    );
  });

  test("page loads of the same page share a name", async () => {
    const { pageName } = await load();
    expect(pageName("/chime/events/jd7f3k2m9x")).toBe("/chime/events/:id");
    expect(pageName("/scout/teams/1678/matches/qm12")).toBe("/scout/teams/:id/matches/:id");
    expect(pageName("/")).toBe("/");
  });
});

describe("captureGroveFeedback", () => {
  // Sentry attaches the month's scarce replay to every feedback event.
  test("an idea is not sent to Sentry", async () => {
    const { initGroveSentry, captureGroveFeedback } = await load();
    initGroveSentry(OPTIONS);
    expect(await captureGroveFeedback({ ...REPORT, kind: "idea" })).toBeUndefined();
    expect(browser.init).not.toHaveBeenCalled();
    expect(browser.captureFeedback).not.toHaveBeenCalled();
  });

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
