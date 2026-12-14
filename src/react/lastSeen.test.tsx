import { beforeEach, describe, expect, test, vi } from "vitest";
import { clearLastSeen, LAST_SEEN_MAX_CHARS, lastSeenKey, readLastSeen, writeLastSeen } from "./lastSeen";
import { memoryStorage } from "./memoryStorage.testutil";

beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));

describe("last-seen storage", () => {
  test("keys name the app, build, person and query", () => {
    expect(lastSeenKey("chime", "V01.02", "user1", "events:upcoming")).toBe("grove:seen:chime:V01.02:user1:events/upcoming");
  });

  test("round-trips Convex values, including ones JSON cannot hold", () => {
    const key = lastSeenKey("chime", "V1", "user1", "events:upcoming");
    writeLastSeen(key, [{ startMs: 5, count: 3n, note: null }]);
    expect(readLastSeen(key)).toEqual([{ startMs: 5, count: 3n, note: null }]);
  });

  test("writing drops this app's other builds and other people, and no other app's", () => {
    const oldBuild = lastSeenKey("chime", "V1", "user1", "events:upcoming");
    const otherUser = lastSeenKey("chime", "V2", "user2", "events:upcoming");
    const sibling = lastSeenKey("chime", "V2", "user1", "access:capabilities");
    const otherApp = lastSeenKey("parts", "V9", "user2", "parts:list");
    const chimelike = lastSeenKey("chime-two", "V1", "user2", "a:b");
    for (const key of [oldBuild, otherUser, sibling, otherApp, chimelike]) writeLastSeen(key, 1);
    localStorage.setItem("unrelated", "kept");

    writeLastSeen(lastSeenKey("chime", "V2", "user1", "events:upcoming"), 2);

    expect(readLastSeen(oldBuild)).toBeUndefined();
    expect(readLastSeen(otherUser)).toBeUndefined();
    expect(readLastSeen(sibling)).toBe(1);
    expect(readLastSeen(otherApp)).toBe(1);
    expect(readLastSeen(chimelike)).toBe(1);
    expect(localStorage.getItem("unrelated")).toBe("kept");
  });

  test("an answer too large to share the origin's storage is not kept", () => {
    const key = lastSeenKey("chime", "V1", "user1", "events:upcoming");
    writeLastSeen(key, "small");
    writeLastSeen(key, "x".repeat(LAST_SEEN_MAX_CHARS + 1));
    expect(readLastSeen(key)).toBeUndefined();
  });

  test("unreadable storage reads as nothing", () => {
    const key = lastSeenKey("chime", "V1", "user1", "events:upcoming");
    localStorage.setItem(key, "{not json");
    expect(readLastSeen(key)).toBeUndefined();
  });

  test("clearing takes every app's answers and nothing else", () => {
    writeLastSeen(lastSeenKey("chime", "V1", "user1", "a:b"), 1);
    writeLastSeen(lastSeenKey("parts", "V1", "user1", "a:b"), 1);
    localStorage.setItem("unrelated", "kept");
    clearLastSeen();
    expect(localStorage.length).toBe(1);
    expect(localStorage.getItem("unrelated")).toBe("kept");
  });
});
