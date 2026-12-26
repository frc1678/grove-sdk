import { cleanup, render } from "@testing-library/react";
import { makeFunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { clearLastSeen, lastSeenKey, readLastSeen, writeLastSeen } from "./lastSeen";
import { memoryStorage } from "./memoryStorage.testutil";
import { GroveContext, type GroveContextValue } from "./provider";
import { useCachedQuery } from "./useCachedQuery";

// The live answer is whatever this holds; undefined is "still loading".
let live: unknown;
const asked: unknown[] = [];
vi.mock("convex/react", async (original) => ({
  ...(await original<typeof import("convex/react")>()),
  useQuery: (_query: unknown, args: unknown) => {
    asked.push(args);
    return args === "skip" ? undefined : live;
  },
}));

const upcoming = makeFunctionReference<"query", { nowMs: number }, number[]>("events:upcoming");

function jwt(userId: string) {
  return `e30.${btoa(JSON.stringify({ sub: `${userId}|session1` }))}.sig`;
}

function context(token: string | null, sandboxActive = false): GroveContextValue {
  return { token, appSlug: "chime", appVersion: "V1", app: { sandbox: { active: sandboxActive } } } as unknown as GroveContextValue;
}

function show(value: GroveContextValue, args: { nowMs: number } | "skip" = { nowMs: 1 }, revive?: (seen: number[]) => number[]) {
  const seen: (number[] | undefined)[] = [];
  function Probe() {
    seen.push(useCachedQuery(upcoming, args, revive === undefined ? undefined : { revive }));
    return null;
  }
  const tree = () => (
    <GroveContext.Provider value={value}>
      <Probe />
    </GroveContext.Provider>
  );
  const view = render(tree());
  return { seen, rerender: () => view.rerender(tree()) };
}

const KEY = lastSeenKey("chime", "V1", "user1", "events:upcoming");

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  live = undefined;
  asked.length = 0;
});
afterEach(() => {
  cleanup();
  clearLastSeen();
});

describe("useCachedQuery", () => {
  test("nothing stored and nothing live is undefined, as useQuery", () => {
    expect(show(context(jwt("user1"))).seen.at(-1)).toBeUndefined();
  });

  test("the last visit's answer shows until the live one arrives, then the live one wins and is kept", () => {
    writeLastSeen(KEY, [1, 2]);
    const page = show(context(jwt("user1")));
    expect(page.seen.at(-1)).toEqual([1, 2]);

    live = [3];
    page.rerender();
    expect(page.seen.at(-1)).toEqual([3]);
    expect(readLastSeen(KEY)).toEqual([3]);
  });

  test("a live null is an answer, and replaces what was stored", () => {
    writeLastSeen(KEY, [1, 2]);
    const page = show(context(jwt("user1")));
    live = null;
    page.rerender();
    expect(page.seen.at(-1)).toBeNull();
    expect(readLastSeen(KEY)).toBeNull();
  });

  test("another person's answer is never shown", () => {
    writeLastSeen(KEY, [1, 2]);
    expect(show(context(jwt("user2"))).seen.at(-1)).toBeUndefined();
  });

  test("signed out, nothing is read or written", () => {
    writeLastSeen(KEY, [1, 2]);
    live = [9];
    expect(show(context(null)).seen.at(-1)).toEqual([9]);
    expect(readLastSeen(KEY)).toEqual([1, 2]);
  });

  test("revive sees the stored answer first; one that throws shows nothing", () => {
    writeLastSeen(KEY, [1, 2, 3]);
    expect(show(context(jwt("user1")), { nowMs: 1 }, (seen) => seen.filter((n) => n > 1)).seen.at(-1)).toEqual([2, 3]);
    cleanup();
    expect(
      show(context(jwt("user1")), { nowMs: 1 }, () => {
        throw new Error("shape changed");
      }).seen.at(-1),
    ).toBeUndefined();
  });

  test('"skip" asks nothing and shows nothing, stored or not', () => {
    writeLastSeen(KEY, [1, 2]);
    const page = show(context(jwt("user1")), "skip");
    expect(page.seen.at(-1)).toBeUndefined();
    expect(asked).toEqual(["skip"]);
  });

  test("a tutorial's practice answers are not kept", () => {
    live = [7];
    show(context(jwt("user1"), true));
    expect(readLastSeen(KEY)).toBeUndefined();
  });
});
