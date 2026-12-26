import { ConvexReactClient } from "convex/react";
import { anyApi } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { reconnectOnReturn, trackSockets } from "./reconnect";

// The real Convex client on a stand-in socket. The first two tests rest on
// something Convex does not document: that it listens for the browser's
// `online` event and then tries at once. If they fail after a Convex
// upgrade, look for that listener in its web_socket_manager.

// "refuse" closes a new socket at once; "hang" never answers it.
// A number is a slow link: it answers after that many milliseconds.
let network: "up" | "refuse" | "hang" | number = "up";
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
    this.addEventListener("open", () => this.onopen?.());
    const open = () => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
    };
    if (network === "up") queueMicrotask(open);
    else if (typeof network === "number") setTimeout(open, network);
    else if (network === "refuse") queueMicrotask(() => this.close());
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
  stop = reconnectOnReturn([{ client, takeHung: tracked.takeHung }]);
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

async function drop(how: typeof network, ms: number) {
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

test("with nobody touching the page a try gets Convex's whole minute, and its socket is then closed", async () => {
  await drop("hang", 12_000);
  const hung = sockets.at(-1)!;
  await vi.advanceTimersByTimeAsync(40_000);
  expect(hung.readyState).toBe(0);
  // Convex has started another by now. In Chrome that one waits for this one.
  await vi.advanceTimersByTimeAsync(12_000);
  expect(hung.readyState).toBe(3);
  expect(connected()).toBe(true);
});

test("returns to the page close two tries in an outage, not more", async () => {
  network = "hang";
  sockets.at(-1)!.close();
  await vi.advanceTimersByTimeAsync(3_000);
  const before = sockets.length;
  for (let i = 0; i < 10; i += 1) {
    comeBack();
    await vi.advanceTimersByTimeAsync(5_000);
  }
  expect(sockets.length - before).toBe(2);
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

// How long until the link is back, with someone returning to the page every
// `returnsMs`. Convex pings nobody here, so stop at the first connection.
async function untilConnected(returnsMs?: number) {
  for (let ms = 0; ms < 300_000; ms += 500) {
    if (connected()) return ms;
    if (returnsMs !== undefined && ms % returnsMs === 0) comeBack();
    await vi.advanceTimersByTimeAsync(500);
  }
  return Infinity;
}

// Convex's first wait, after a refusal, is under two seconds here.
test.each([6_000, 10_000, 25_000, 45_000, 58_000])("a link that takes %i ms to answer connects on the first try, or soon after with someone returning every five seconds", async (answerMs) => {
  await drop("refuse", 1_000);
  network = answerMs;
  expect(await untilConnected()).toBeLessThan(answerMs + 4_000);
  await drop("refuse", 1_000);
  network = answerMs;
  expect(await untilConnected(5_000)).toBeLessThan(answerMs + 20_000);
});

test("after a long outage the first return is as quick as after a short one, and so is the next outage's", async () => {
  for (let outage = 0; outage < 2; outage += 1) {
    network = "hang";
    sockets.at(-1)!.close();
    await vi.advanceTimersByTimeAsync(400_000);
    // Six seconds into a try, so there is one to give up on.
    for (const tries = sockets.length; sockets.length === tries; ) await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(connected()).toBe(false);
    network = "up";
    comeBack();
    await vi.advanceTimersByTimeAsync(400);
    expect(connected()).toBe(true);
  }
});
