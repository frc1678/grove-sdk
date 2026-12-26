import { cleanup, render, waitFor } from "@testing-library/react";
import { useQuery } from "convex/react";
import { anyApi } from "convex/server";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RequireSignedIn } from "./guards";
import { memoryStorage } from "./memoryStorage.testutil";
import { GroveProvider } from "./provider";

// A launch by someone with a session on the device, through the whole
// GroveProvider and the real Convex and Convex Auth clients, against
// stand-ins for the two deployments: which tokens go out, and how often
// the session is refreshed.

// Deployments of its own for every test: Convex's clients go on retrying
// after the page is gone, and must not be counted in the next test.
let run = 0;
let GROVE = "";
let APP = "";

let serial = 0;
function jwt(expiresInSeconds: number, role = "student") {
  const now = Math.floor(Date.now() / 1000);
  const payload = { sub: "u1|s1", iat: now + expiresInSeconds - 3600, exp: now + expiresInSeconds, serial: ++serial, role, effectiveRole: role, status: "active" };
  return `${btoa('{"alg":"RS256"}')}.${btoa(JSON.stringify(payload)).replace(/=+$/, "")}.sig`;
}

const authenticated: { host: string; token: string }[] = [];
const accepts = { refresh: true };
// Down: every new socket is refused. A host in `slow` answers when let go.
const network = { down: false, slow: "", release: [] as (() => void)[] };
const sockets: Deployment[] = [];
// The Grove's live answer to users.me, and the role it writes in new tokens.
const account = { role: "student", issues: "student" };
let mounts = 0;
let refreshed: string[] = [];

function encoded(n: number) {
  return btoa(String.fromCharCode(n, 0, 0, 0, 0, 0, 0, 0));
}

class Deployment extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  private version = { querySet: 0, identity: 0, ts: encoded(0) };
  private clock = 0;
  private url: string;
  constructor(url: string) {
    super();
    this.url = url;
    // Property handlers are Convex's and were there first, as in a browser.
    this.addEventListener("open", () => this.onopen?.());
    this.addEventListener("close", () => this.onclose?.({ code: 1006, reason: "" }));
    if (url.includes(`-${run}.`)) sockets.push(this);
    const open = () => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
    };
    if (network.down) setTimeout(() => this.close(), 0);
    else if (network.slow !== "" && url.includes(network.slow)) network.release.push(open);
    else setTimeout(open, 0);
  }
  private answer(next: object, modifications: object[] = []) {
    const startVersion = this.version;
    this.version = { ...startVersion, ...next, ts: encoded(++this.clock) };
    const message = { type: "Transition", startVersion, endVersion: this.version, modifications, clientClockSkew: 0, serverTs: 0 };
    setTimeout(() => this.onmessage?.({ data: JSON.stringify(message) }), 0);
  }
  send(data: string) {
    const message = JSON.parse(data) as { type: string; value: string; baseVersion: number; newVersion: number; modifications: { type: string; queryId: number; udfPath: string }[] };
    if (message.type === "Authenticate") {
      const host = new URL(this.url).host;
      if (host.includes(`-${run}.`)) authenticated.push({ host, token: message.value });
      if (message.value !== undefined && JSON.parse(atob(message.value.split(".")[1]!)).exp * 1000 < Date.now()) {
        const refusal = { type: "AuthError", error: "expired", baseVersion: message.baseVersion, authUpdateAttempted: true };
        setTimeout(() => this.onmessage?.({ data: JSON.stringify(refusal) }), 0);
        return;
      }
      this.answer({ identity: message.baseVersion + 1 });
    } else if (message.type === "ModifyQuerySet") {
      const asked = message.modifications.filter(({ type, udfPath }) => type === "Add" && udfPath === "users:me");
      const me = { _id: "u1", _creationTime: 0, role: account.role, effectiveRole: account.role, status: "active" };
      this.answer(
        { querySet: message.newVersion },
        asked.map(({ queryId }) => ({ type: "QueryUpdated", queryId, value: me, logLines: [], journal: null })),
      );
    }
  }
  close() {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    setTimeout(() => this.dispatchEvent(new Event("close")), 0);
  }
}

function Page() {
  useQuery(anyApi.events!.upcoming!, {});
  useEffect(() => {
    mounts += 1;
  }, []);
  return null;
}

function launch(token: string) {
  const namespace = GROVE.replace(/[^a-zA-Z0-9]/g, "");
  localStorage.setItem(`__convexAuthJWT_${namespace}`, token);
  localStorage.setItem(`__convexAuthRefreshToken_${namespace}`, "refresh-1");
  render(
    <GroveProvider groveUrl={GROVE} appUrl={APP} appName="Test" appSlug="test">
      <RequireSignedIn>
        <Page />
      </RequireSignedIn>
    </GroveProvider>,
  );
}

const hosts = () => new Set(authenticated.map(({ host }) => host));

beforeEach(() => {
  run += 1;
  GROVE = `https://grove-test-${run}.convex.cloud`;
  APP = `https://app-test-${run}.convex.cloud`;
  authenticated.length = 0;
  refreshed = [];
  accepts.refresh = true;
  Object.assign(network, { down: false, slow: "", release: [] });
  sockets.length = 0;
  Object.assign(account, { role: "student", issues: "student" });
  mounts = 0;
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("WebSocket", Deployment);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL) => {
      if (!String(url).startsWith(GROVE) || !accepts.refresh) throw new TypeError("Failed to fetch");
      const token = jwt(3600, account.issues);
      refreshed.push(token);
      return new Response(
        JSON.stringify({ status: "success", value: { tokens: { token, refreshToken: "refresh-2" } }, logLines: [] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

test("an expired token goes to neither deployment: it is traded first, once", async () => {
  launch(jwt(-600));
  await waitFor(() => expect(hosts().size).toBe(2));
  await settle();
  expect(refreshed).toHaveLength(1);
  expect(authenticated.map(({ token }) => token)).toEqual([refreshed[0], refreshed[0]]);
});

test("a token still good is used as it is, with nothing asked of the Grove's sign-in", async () => {
  const token = jwt(3000);
  launch(token);
  await waitFor(() => expect(hosts().size).toBe(2));
  await settle();
  expect(refreshed).toHaveLength(0);
  expect(authenticated.map((sent) => sent.token)).toEqual([token, token]);
});

test("someone whose role changed since their token was issued gets a new one on both deployments, and keeps their page", async () => {
  Object.assign(account, { role: "lead", issues: "lead" });
  const token = jwt(3000, "student");
  launch(token);
  await waitFor(() => expect(authenticated).toHaveLength(4));
  await settle();
  expect(refreshed).toHaveLength(1);
  expect(new Set(authenticated.slice(2).map((sent) => sent.token))).toEqual(new Set(refreshed));
  expect(new Set(authenticated.slice(2).map((sent) => sent.host)).size).toBe(2);
  expect(mounts).toBe(1);
});

test("a Grove whose tokens never agree with its answer is asked for one new token, not for ever", async () => {
  account.role = "lead";
  launch(jwt(3000, "student"));
  await waitFor(() => expect(authenticated).toHaveLength(4));
  await settle();
  expect(refreshed).toHaveLength(1);
  expect(authenticated).toHaveLength(4);
});

// Away from the page with the phone locked: both sockets gone, and Convex
// already waiting between tries.
async function loseConnection() {
  network.down = true;
  for (const socket of [...sockets]) socket.close();
  await new Promise((resolve) => setTimeout(resolve, 2500));
  authenticated.length = 0;
  sockets.length = 0;
  network.down = false;
}
const comeBack = () => document.dispatchEvent(new Event("visibilitychange"));
const lastTokens = () => ["grove", "app"].map((name) => authenticated.filter(({ host }) => host.startsWith(name)).at(-1)?.token);

test("coming back with an expired token and no connection gets one new token, on both deployments, and keeps the page", async () => {
  launch(jwt(3000));
  await waitFor(() => expect(hosts().size).toBe(2));
  await settle();
  await loseConnection();
  // Frozen for an hour: no timer renewed the token.
  const later = Date.now() + 3_600_000 - performance.now();
  vi.spyOn(Date, "now").mockImplementation(() => later + performance.now());
  comeBack();
  await waitFor(() => expect(refreshed).toHaveLength(1), { timeout: 5000 });
  await waitFor(() => expect(lastTokens()).toEqual([refreshed[0], refreshed[0]]), { timeout: 5000 });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(refreshed).toHaveLength(1);
  expect(lastTokens()).toEqual([refreshed[0], refreshed[0]]);
  // One refused with the old token, one with the new, for each.
  expect(sockets.length).toBeLessThanOrEqual(4);
  expect(mounts).toBe(1);
}, 15_000);

test("a role changed while the connection was gone reaches both deployments once, and keeps the page", async () => {
  launch(jwt(3000));
  await waitFor(() => expect(hosts().size).toBe(2));
  await settle();
  await loseConnection();
  Object.assign(account, { role: "lead", issues: "lead" });
  comeBack();
  await waitFor(() => expect(refreshed).toHaveLength(1), { timeout: 5000 });
  await waitFor(() => expect(lastTokens()).toEqual([refreshed[0], refreshed[0]]), { timeout: 5000 });
  await settle();
  expect(refreshed).toHaveLength(1);
  expect(sockets).toHaveLength(2);
  expect(mounts).toBe(1);
}, 15_000);

test("a changed role that arrives while the app is still connecting is what the app connects with", async () => {
  launch(jwt(3000));
  await waitFor(() => expect(hosts().size).toBe(2));
  await settle();
  await loseConnection();
  Object.assign(account, { role: "lead", issues: "lead" });
  network.slow = "app-test";
  comeBack();
  await waitFor(() => expect(refreshed).toHaveLength(1), { timeout: 5000 });
  await settle();
  expect(hosts().size).toBe(1);
  // Someone looks away and back meanwhile: the young try is left alone.
  comeBack();
  await new Promise((resolve) => setTimeout(resolve, 400));
  for (const open of network.release) open();
  await waitFor(() => expect(refreshed).toHaveLength(1), { timeout: 5000 });
  await waitFor(() => expect(lastTokens()).toEqual([refreshed[0], refreshed[0]]), { timeout: 5000 });
  await settle();
  expect(refreshed).toHaveLength(1);
  expect(mounts).toBe(1);
}, 15_000);

// Last: Convex Auth goes on retrying the refresh, holding the lock that every
// refresh on the page takes.
test("a trade the network fails leaves Convex to go on with the token it has", async () => {
  accepts.refresh = false;
  const token = jwt(-600);
  launch(token);
  // Convex Auth's own retries come first.
  await waitFor(() => expect(authenticated.some((sent) => sent.host.startsWith("grove") && sent.token === token)).toBe(true), {
    timeout: 8000,
  });
}, 10_000);
