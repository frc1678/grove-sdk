import { useConvexConnectionState } from "convex/react";
import { useEffect, useState } from "react";

// A blip that heals itself is not worth interrupting anyone for.
const SLOW_MS = 4_000;

// A page keeps showing what it had when the connection drops, and an old
// answer reads exactly like a current one. This says so, and how old it is,
// along the bottom and letting taps through: it stays for as long as the
// connection is gone, and a toast would cover the menu button all that time.
/** GroveShell shows this with `connectionNotice`; an app with its own header can mount it itself, inside GroveProvider. */
export function ConnectionNotice() {
  const { isWebSocketConnected: live, inflightMutations: unsaved } = useConvexConnectionState();
  const [lostAt, setLostAt] = useState<number | null>(null);
  useEffect(() => {
    if (live) return;
    const since = Date.now();
    const timer = setTimeout(() => setLostAt(since), SLOW_MS);
    return () => {
      clearTimeout(timer);
      setLostAt(null);
    };
  }, [live]);

  // The live region is always there: a screen reader announces a change
  // inside one, not one that arrives with its words already in it.
  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-4 pb-[max(1rem,env(safe-area-inset-bottom))] print:hidden"
    >
      {lostAt !== null && (
        <p className="rounded-lg border border-amber-500 bg-amber-100 px-3 py-2 text-center text-sm text-amber-950 shadow-md dark:bg-amber-950 dark:text-amber-100">
          No connection since {new Date(lostAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. This page may be out of date.
          {unsaved > 0 && (
            <span className="font-medium">
              {" "}
              {unsaved === 1 ? "1 change is" : `${unsaved} changes are`} not saved yet. Keep this page open.
            </span>
          )}
        </p>
      )}
    </div>
  );
}
