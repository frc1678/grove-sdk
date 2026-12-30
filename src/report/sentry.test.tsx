import { beforeEach, describe, expect, test, vi } from "vitest";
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
vi.mock("@sentry/browser", () => browser);

const OPTIONS = { dsn: "https://key@sentry.example/1", app: "sim", version: "V03.07", environment: "production" };
const REPORT = { message: "Froze", app: "sim", kind: "bug" as const, url: "https://grove.test/sim/", contextJson: "{}" };

// Each test gets its own copy: the module keeps one Sentry per page.
async function load() {
  vi.resetModules();
  return await import("./sentry");
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("what is sent", () => {
  async function started() {
    const sentry = await load();
    await sentry.initGroveSentry(OPTIONS);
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
    await initGroveSentry(OPTIONS);
    expect(await captureGroveFeedback({ ...REPORT, kind: "idea" })).toBeUndefined();
    expect(browser.captureFeedback).not.toHaveBeenCalled();
  });

  test("a bug is", async () => {
    const { initGroveSentry, captureGroveFeedback } = await load();
    await initGroveSentry(OPTIONS);
    expect(await captureGroveFeedback(REPORT)).toBe("event-1");
  });

  test("without a DSN nothing is loaded", async () => {
    const { captureGroveFeedback } = await load();
    expect(await captureGroveFeedback(REPORT)).toBeUndefined();
    expect(browser.init).not.toHaveBeenCalled();
  });
});
