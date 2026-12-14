import { convexToJson, jsonToConvex, type Value } from "convex/values";

// What a query answered the last time this person had the page open, kept
// on the device so the page can draw it again while the live answer is on
// its way. Storage only; the hook that decides when to use it is
// ./useCachedQuery.ts.
//
// Keys are `grove:seen:<app>:<build>:<user>:<name>`. Every Grove app shares
// one origin and so one localStorage, hence the app; the build is in the
// key because a deploy may change a query's shape and nothing validates
// what comes back out of storage; the user is in it because a phone gets
// handed around.

const PREFIX = "grove:seen:";

// One answer larger than this is not kept: the origin's few megabytes are
// shared by every app, and a landing page's first screen is far smaller.
export const LAST_SEEN_MAX_CHARS = 200_000;

export function lastSeenKey(app: string, build: string, userId: string, name: string): string {
  // The name is last and holds no colon of its own ("events:upcoming" is
  // stored as "events/upcoming"), so everything up to the final colon is
  // "this app, this build, this person": what writeLastSeen keeps.
  return `${PREFIX}${app}:${build}:${userId}:${name.replaceAll(":", "/")}`;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    // Reading the property itself throws where storage is blocked.
    return null;
  }
}

function removeWhere(store: Storage, drop: (key: string) => boolean) {
  for (let index = store.length - 1; index >= 0; index -= 1) {
    const key = store.key(index);
    if (key !== null && drop(key)) store.removeItem(key);
  }
}

export function readLastSeen(key: string): Value | undefined {
  try {
    const raw = storage()?.getItem(key);
    if (raw === null || raw === undefined) return undefined;
    return jsonToConvex(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

// Writes the answer and drops this app's answers from every other build
// and every other person, so the device only ever holds what the person
// using it now last saw. Other apps' answers are theirs to prune.
export function writeLastSeen(key: string, value: Value): void {
  const store = storage();
  if (store === null) return;
  try {
    const app = `${PREFIX}${key.slice(PREFIX.length).split(":")[0]}:`;
    const mine = key.slice(0, key.lastIndexOf(":") + 1);
    removeWhere(store, (other) => other.startsWith(app) && !other.startsWith(mine));
    const text = JSON.stringify(convexToJson(value));
    if (text.length > LAST_SEEN_MAX_CHARS) {
      store.removeItem(key);
      return;
    }
    store.setItem(key, text);
  } catch {
    // Full or blocked storage costs the next visit its head start, no more.
  }
}

// Every app's answers, on sign-out: the next person at this device starts
// with nothing of the last one's.
export function clearLastSeen(): void {
  const store = storage();
  if (store === null) return;
  try {
    removeWhere(store, (key) => key.startsWith(PREFIX));
  } catch {
    // Nothing to do about storage that refuses.
  }
}
