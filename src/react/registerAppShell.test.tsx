import { readFileSync } from "node:fs";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { memoryStorage } from "./memoryStorage.testutil";
import { GroveProvider } from "./provider";

// When a page asks the app shell's worker for the current build.

const postMessage = vi.fn();
const register = vi.fn(async () => undefined);
let visibility = "visible";

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  visibility = "visible";
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("__GROVE_APP_SHELL__", "/chime/");
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { controller: { postMessage }, register } });
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility as DocumentVisibilityState);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
});

const open = () => render(<GroveProvider groveUrl="https://grove.convex.cloud" appUrl="https://app.convex.cloud" appName="Chime" children={null} />);

test("the page has the connection to itself before it asks, once, in words the worker knows", () => {
  open();
  vi.advanceTimersByTime(4_900);
  expect(postMessage).not.toHaveBeenCalled();
  expect(register).not.toHaveBeenCalled();
  vi.advanceTimersByTime(200);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(postMessage).toHaveBeenCalledOnce();
  expect(register).toHaveBeenCalledWith("/chime/sw.js", { scope: "/chime/" });
  expect(readFileSync("src/build/appShellWorker.js", "utf8")).toContain(JSON.stringify(postMessage.mock.calls[0]![0]));
});

test("a page that leaves the screen sooner asks then", () => {
  open();
  vi.advanceTimersByTime(1_000);
  visibility = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  expect(postMessage).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(10_000);
  expect(postMessage).toHaveBeenCalledOnce();
});
