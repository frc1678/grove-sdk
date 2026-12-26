import { useQuery } from "convex/react";
import { getFunctionName, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";
import type { Value } from "convex/values";
import { useEffect, useMemo, useReducer } from "react";
import { keepLastSeen, lastSeenKey, readLastSeen } from "./lastSeen";
import { useGrove } from "./provider";
import { readTokenClaims } from "./session";

// useQuery on the app's own deployment, with a head start: until the live
// answer arrives it returns what the same person saw on their last visit,
// straight off the device.
//
// This exists for the first screen someone lands on. Without it a launch
// shows a loading state while the socket connects, signs in and runs the
// query; with it the page is drawn as soon as the script runs and the live
// answer replaces it in place.
//
// It is not a second copy of the data. Nothing here is ever written to by
// the page, the live answer always wins the moment it exists, and Convex
// stays the only thing the page subscribes to. Use it for what a landing
// page shows first, not as a general replacement for useQuery: a stale
// answer is only harmless where the person will see it corrected within a
// moment and cannot act on the difference. Pair it with
// <RequireSignedIn when="stored"> to draw on an expired token too.
//
// One answer is kept per query, not per set of arguments, so it suits a
// query whose arguments are fixed or mean "now" (yesterday's answer is
// exactly the head start wanted this morning), and not one whose arguments
// pick a document: /things/a would open on /things/b's answer. Pass "skip"
// as the arguments, as with useQuery, to ask and show nothing.
//
// `revive` sees the stored answer before it is shown, for the parts of it
// that time alone makes wrong (yesterday's meetings in an upcoming list).
export function useCachedQuery<Query extends FunctionReference<"query">>(
  query: Query,
  args: FunctionArgs<Query> | "skip",
  options?: {
    revive?: (seen: FunctionReturnType<Query>) => FunctionReturnType<Query>;
  },
): FunctionReturnType<Query> | undefined {
  const live: FunctionReturnType<Query> | undefined = useQuery(query, ...([args] as never));
  const { token, app, appSlug, appVersion } = useGrove();
  const userId = useMemo(() => readTokenClaims(token)?.sub?.split("|")[0] || null, [token]);
  const skipped = args === "skip";
  const name = getFunctionName(query);
  const key = userId === null || skipped ? null : lastSeenKey(appSlug, appVersion, userId, name);

  const revive = options?.revive;
  const seen = useMemo(() => {
    if (key === null) return undefined;
    const unsaved = app.unsaved?.heldFor(name, key);
    const stored = (unsaved !== undefined ? unsaved : readLastSeen(key)) as FunctionReturnType<Query> | undefined;
    if (stored === undefined) return undefined;
    try {
      return revive === undefined ? stored : revive(stored);
    } catch {
      return undefined;
    }
    // `revive` is deliberately not a dependency: storage is read once per
    // person, not every time a caller passes a new closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const [settled, onSettled] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    // In a tutorial the answers on screen are practice data, some of it
    // made up in the browser: never what the next real visit should open on.
    if (key === null || live === undefined || app.sandbox?.active) return;
    // Nor is a change the server has not accepted (an optimistic update):
    // closed now, the page would open on it next time as if it were saved.
    // The last saved answer stays stored, and this looks again once the
    // change has settled, which may be with the very same answer.
    if (app.unsaved?.has(name)) {
      app.unsaved.hold(name, key, live);
      return app.unsaved.onSettled(onSettled);
    }
    keepLastSeen(key, live as Value);
  }, [key, name, live, app, settled]);

  // Not `live ?? seen`: a live null is an answer ("there is none now"), and
  // must replace what was there last time.
  return live !== undefined ? live : seen;
}
