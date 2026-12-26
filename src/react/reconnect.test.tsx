import { ConvexReactClient } from "convex/react";
import { anyApi } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { reconnectOnReturn, trackSockets } from "./reconnect";

// The real Convex client on a stand-in socket. The first two tests rest on
// something Convex does not document: that it listens for the browser's
// `online` event and then tries at once. If they fail after a Convex
// upgrade, look for that listener in its web_socket_manager.

// "refuse" closes a new socket at once; "hang" never answers it.
let network: "up" | "refuse" | "hang" = "up";
const sockets: Socket[] = [];
class Socket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  constructor(_url: string | URL) {
    super();
    sockets.push(this);
    // As a browser does: handlers set as properties run in the order they
    // were set, among the listeners.
    this.addEventListener("close", (event) => this.onclose?.(Object.assign(event, { code: 1006, reason: "" })));
    if (network === "up") {
      queueMicrotask(() => {
        this.readyState = 1;
        this.onopen?.();
      });
    } else if (network === "refuse") queueMicrotask(() => this.close());
  }
  send() {}
  close() {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    queueMicrotask(() => {
      this.readyState = 3;
      this.dispatchEvent(new Event("close"));
    });
  }
}

let client: ConvexReactClient;
let stop: () => void;
const connected = () => client.connectionState().isWebSocketConnected;
const comeBack = () => document.dispatchEvent(new Event("visibilitychange"));

beforeEach(async () => {
  vi.useFakeTimers();
  // The longest of Convex's waits, and of the spread.
  vi.spyOn(Math, "random").mockReturnValue(0.99);
  vi.stubGlobal("WebSocket", Socket);
  network = "up";
  sockets.length = 0;
  const tracked = trackSockets();
  client = new ConvexReactClient("https://example.convex.cloud", {
    webSocketConstructor: tracked.webSocketConstructor,
    unsavedChangesWarning: false,
    logger: false,
  });
  client.watchQuery(anyApi.a!.b!, {}).onUpdate(() => undefined);
  stop = reconnectOnReturn([{ client, hung: tracked.hung }]);
  await vi.advanceTimersByTimeAsync(10);
  expect(connected()).toBe(true);
});
afterEach(async () => {
  stop();
  const closed = client.close();
  // Convex waits for a socket that is still connecting.
  for (const socket of sockets) socket.close();
  await closed;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function drop(how: "refuse" | "hang", ms: number) {
  network = how;
  sockets.at(-1)!.close();
  await vi.advanceTimersByTimeAsync(ms);
  expect(connected()).toBe(false);
  network = "up";
}

test("coming back to the page tries again at once, not at the end of Convex's wait", async () => {
  await drop("refuse", 40_000);
  comeBack();
  await vi.advanceTimersByTimeAsync(400);
  expect(connected()).toBe(true);
});

test("a try that hangs is given up for a new one", async () => {
  await drop("hang", 12_000);
  comeBack();
  await vi.advanceTimersByTimeAsync(400);
  expect(connected()).toBe(true);
});

test("a try that has only just begun is left to finish", async () => {
  await drop("hang", 4_000);
  const before = sockets.length;
  comeBack();
  await vi.advanceTimersByTimeAsync(400);
  expect(sockets).toHaveLength(before);
});

test("a hung try ends by itself with nobody touching the page", async () => {
  await drop("hang", 12_000);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(connected()).toBe(true);
});

test("a page shown again and again asks once in three seconds", async () => {
  await drop("refuse", 40_000);
  network = "refuse";
  const before = sockets.length;
  for (let i = 0; i < 20; i += 1) {
    comeBack();
    await vi.advanceTimersByTimeAsync(100);
  }
  // One from coming back, and at most one of Convex's own.
  expect(sockets.length - before).toBeLessThanOrEqual(2);
});

test("nothing is fired while connected, hidden, or known to be offline", async () => {
  const online = vi.fn();
  window.addEventListener("online", online);
  comeBack();
  await vi.advanceTimersByTimeAsync(400);
  await drop("refuse", 40_000);
  vi.spyOn(document, "visibilityState", "get").mockReturnValueOnce("hidden");
  comeBack();
  await vi.advanceTimersByTimeAsync(400);
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  comeBack();
  await vi.advanceTimersByTimeAsync(400);
  window.removeEventListener("online", online);
  expect(online).not.toHaveBeenCalled();
});
