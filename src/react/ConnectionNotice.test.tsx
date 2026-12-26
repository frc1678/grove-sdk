import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ConnectionNotice } from "./ConnectionNotice";

const state = { isWebSocketConnected: true, inflightMutations: 0 };
vi.mock("convex/react", () => ({ useConvexConnectionState: () => ({ ...state }) }));

const text = () => screen.getByRole("status").textContent;
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 0, 5, 14, 5) });
  Object.assign(state, { isWebSocketConnected: true, inflightMutations: 0 });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test("a blip says nothing; a lost connection says since when, until it is back", async () => {
  const view = render(<ConnectionNotice />);
  const now = (live: boolean) => {
    state.isWebSocketConnected = live;
    view.rerender(<ConnectionNotice />);
  };
  now(false);
  await wait(3_000);
  now(true);
  await wait(5_000);
  expect(text()).toBe("");

  now(false);
  await wait(4_100);
  // From when it was lost, not from when this said so.
  expect(text()).toMatch(/^No connection since \D*(2|14):05\D*This page may be out of date\.$/);
  now(true);
  expect(text()).toBe("");
});

test("changes still to be saved are counted, so nobody closes the page on them", async () => {
  Object.assign(state, { isWebSocketConnected: false, inflightMutations: 1 });
  const view = render(<ConnectionNotice />);
  await wait(4_100);
  expect(text()).toContain("1 change is not saved yet. Keep this page open.");
  state.inflightMutations = 2;
  view.rerender(<ConnectionNotice />);
  expect(text()).toContain("2 changes are not saved yet.");
});
