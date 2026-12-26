import type { ConvexReactClient } from "convex/react";

// Getting back online when someone comes back to the page.
//
// Convex waits longer and longer between tries, up to about 20 seconds, and
// starts again at once only on the browser's `online` event. A phone that is
// unlocked, or that kept its Wi-Fi while the venue's internet was out, never
// fires one, so the person looks at an old page until the wait runs out.
//
// Coming back to the page is the moment to try. There is no public way to
// ask Convex for that, so this fires the `online` event it listens for,
// which Convex ignores unless it is waiting between tries. That listener is
// not documented: reconnect.test.tsx runs the real client and fails if a
// Convex upgrade drops it, and all that is lost then is the head start.

// Spread out, for a room of people picking their phones up together, and
// never more often than this however often a page is shown.
const SPREAD_MS = 300;
const AT_MOST_EVERY_MS = 3_000;
// When someone comes back to the page, a try this old with no answer was most
// likely started on a connection that is gone, and is closed for a new one.
// Nothing tells it from a slow one, though, so only twice, the second time
// later, until a socket opens: a venue's Wi-Fi so slow that connecting takes
// most of a minute must still get there.
const HUNG_MS = [4_000, 8_000];
// With nobody coming back a try gets all the time Convex gives it, a minute.
// Convex then starts another but leaves the old socket connecting, and
// Chrome holds the new one behind it for minutes. So close it just after.
const CONVEX_GAVE_UP_MS = 61_000;

/** @internal The sockets a client opens, so a hung one can be given up on. */
export function trackSockets() {
  let latest: { socket: WebSocket; startedAt: number } | null = null;
  let closedEarly = 0;
  if (typeof WebSocket === "undefined") return { webSocketConstructor: undefined, takeHung: () => null };
  class TrackedWebSocket extends WebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      latest = { socket: this, startedAt: Date.now() };
      this.addEventListener("open", () => {
        closedEarly = 0;
      });
      setTimeout(() => {
        if (this.readyState === 0) this.close();
      }, CONVEX_GAVE_UP_MS);
    }
  }
  return {
    webSocketConstructor: TrackedWebSocket as typeof WebSocket,
    /** The try under way, if it is old enough to close. */
    takeHung: () => {
      const hungMs = HUNG_MS[closedEarly];
      if (hungMs === undefined || latest === null || latest.socket.readyState !== 0) return null;
      if (Date.now() - latest.startedAt <= hungMs) return null;
      closedEarly += 1;
      return latest.socket;
    },
  };
}

type Connection = { client: Pick<ConvexReactClient, "connectionState">; takeHung: () => WebSocket | null };

/** @internal Returns the function that stops it. */
export function reconnectOnReturn(connections: Connection[]): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = -Infinity;
  const tryNow = () => window.dispatchEvent(new Event("online"));
  const onReturn = () => {
    if (document.visibilityState !== "visible" || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      // Really offline: the browser will fire the event itself.
      if (navigator.onLine === false || Date.now() - last < AT_MOST_EVERY_MS) return;
      const down = connections.filter(({ client }) => !client.connectionState().isWebSocketConnected);
      if (down.length === 0) return;
      last = Date.now();
      for (const { takeHung } of down) {
        const socket = takeHung();
        // Convex's own close handler was added first, so by the time this
        // one runs it is waiting between tries.
        socket?.addEventListener("close", tryNow, { once: true });
        socket?.close();
      }
      tryNow();
    }, Math.random() * SPREAD_MS);
  };
  document.addEventListener("visibilitychange", onReturn);
  // A page the browser had put away whole, brought back with "back".
  window.addEventListener("pageshow", onReturn);
  return () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onReturn);
    window.removeEventListener("pageshow", onReturn);
  };
}
