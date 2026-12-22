import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const toast = vi.hoisted(() => Object.assign(vi.fn(), { dismiss: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const { entryScript, UPDATE_CHECK_GAP_MS, UPDATE_CHECK_MS, useUpdateNotice } = await import("./updateNotice");

// Vitest's BASE_URL is "/".
const page = (name: string) =>
  `<!doctype html><html><head><script type="module" crossorigin src="/assets/${name}.js"></script></head><body></body></html>`;

let served: string | Error;
let visibility: DocumentVisibilityState;
const fetchPage = vi.fn(async () => {
  if (served instanceof Error) throw served;
  return new Response(served);
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchPage);
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  document.head.innerHTML = '<script type="module" crossorigin src="/assets/index-old.js"></script>';
  served = page("index-old");
});
afterEach(() => {
  cleanup();
  document.head.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetchPage.mockClear();
  toast.mockClear();
  toast.dismiss.mockClear();
});

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const comeBack = async () => {
  document.dispatchEvent(new Event("visibilitychange"));
  await wait(0);
};

describe("entryScript", () => {
  test("finds the build's entry under the app's own base", () => {
    const html = page("index-a1").replace("/assets/", "/chime/assets/");
    expect(entryScript(html, "/chime/")).toBe("/chime/assets/index-a1.js");
  });

  test("another app's page, an error page and the dev server have none", () => {
    expect(entryScript(page("index-a1"), "/chime/")).toBeNull();
    expect(entryScript("<html><body>502</body></html>", "/")).toBeNull();
    expect(entryScript('<script type="module" src="/chime/@vite/client"></script>', "/chime/")).toBeNull();
  });
});

describe("useUpdateNotice", () => {
  test("says nothing while the tab runs the current build", async () => {
    renderHook(() => useUpdateNotice("Chime"));
    await wait(UPDATE_CHECK_MS * 3);
    expect(fetchPage).toHaveBeenCalledTimes(4);
    expect(toast).not.toHaveBeenCalled();
  });

  test("a tab that opened on an old copy is told at once", async () => {
    served = page("index-new");
    renderHook(() => useUpdateNotice("Chime"));
    await wait(0);
    expect(toast).toHaveBeenCalledWith("Chime was updated", expect.objectContaining({ duration: Infinity }));
  });

  test("a deploy while the tab is open is offered once, and the next deploy again", async () => {
    renderHook(() => useUpdateNotice("Chime"));
    await wait(0);
    served = page("index-new");
    await wait(UPDATE_CHECK_MS * 3);
    expect(toast).toHaveBeenCalledTimes(1);
    served = page("index-newer");
    await wait(UPDATE_CHECK_MS);
    expect(toast).toHaveBeenCalledTimes(2);
  });

  test("a rollback to this tab's build takes the notice down", async () => {
    served = page("index-new");
    renderHook(() => useUpdateNotice("Chime"));
    await wait(0);
    served = page("index-old");
    await wait(UPDATE_CHECK_MS);
    expect(toast.dismiss).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledTimes(1);
  });

  test("a hidden tab does not ask; coming back asks, at most once a minute", async () => {
    visibility = "hidden";
    renderHook(() => useUpdateNotice("Chime"));
    await wait(UPDATE_CHECK_MS * 2);
    expect(fetchPage).not.toHaveBeenCalled();
    visibility = "visible";
    await comeBack();
    await comeBack();
    expect(fetchPage).toHaveBeenCalledTimes(1);
    await wait(UPDATE_CHECK_GAP_MS);
    await comeBack();
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  test("offline is not an update, and the next check still works", async () => {
    served = new Error("offline");
    renderHook(() => useUpdateNotice("Chime"));
    await wait(0);
    expect(toast).not.toHaveBeenCalled();
    served = page("index-new");
    await wait(UPDATE_CHECK_MS);
    expect(toast).toHaveBeenCalledTimes(1);
  });

  test("turned off, it never asks", async () => {
    renderHook(() => useUpdateNotice("Chime", false));
    await wait(UPDATE_CHECK_MS);
    expect(fetchPage).not.toHaveBeenCalled();
  });
});
