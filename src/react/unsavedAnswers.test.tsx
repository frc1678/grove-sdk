import { act, cleanup, render, waitFor } from "@testing-library/react";
import { ConvexProvider, useMutation } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SandboxConvexClient } from "../sandbox/client";
import { clearLastSeen, LAST_SEEN_WRITE_MS, lastSeenKey } from "./lastSeen";
import { memoryStorage } from "./memoryStorage.testutil";
import { GroveContext, type GroveContextValue } from "./provider";
import { useCachedQuery } from "./useCachedQuery";

// useCachedQuery against the real Convex client and a stand-in for the
// deployment, because the question is one of order: what the client says
// is on screen, and what the server has accepted, at the moment of storing.

const list = makeFunctionReference<"query", Record<string, never>, string[]>("things:list");
const add = makeFunctionReference<"mutation", { name: string }, null>("things:add");
const touch = makeFunctionReference<"mutation", Record<string, never>, null>("things:touch");
const slow = makeFunctionReference<"action", Record<string, never>, null>("things:slow");

const encoded = (n: number) => btoa(String.fromCharCode(n, 0, 0, 0, 0, 0, 0, 0));
type Message = { type: string; requestId: number; udfPath: string; args: { name: string }[]; newVersion: number; modifications: { type: string; queryId: number }[] };

// What the server holds, and whether it is answering mutations.
const server = { things: ["a"], answering: true, refuses: false, socket: null as Deployment | null };
let run = 0;

class Deployment {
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
  private queryId: number | null = null;
  private unanswered: Message[] = [];
  constructor(url: string | URL) {
    if (String(url).includes(`-${run}.`)) server.socket = this;
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }
  private tell(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  transition(next: object = {}) {
    const startVersion = this.version;
    this.version = { ...startVersion, ...next, ts: encoded(++this.clock) };
    const modifications =
      this.queryId === null ? [] : [{ type: "QueryUpdated", queryId: this.queryId, value: server.things, logLines: [], journal: null }];
    this.tell({ type: "Transition", startVersion, endVersion: this.version, modifications, clientClockSkew: 0, serverTs: 0 });
  }
  send(data: string) {
    const message = JSON.parse(data) as Message;
    if (message.type === "ModifyQuerySet") {
      for (const change of message.modifications) this.queryId = change.type === "Add" ? change.queryId : null;
      queueMicrotask(() => this.transition({ querySet: message.newVersion }));
    } else if (message.type === "Mutation" || message.type === "Action") {
      this.unanswered.push(message);
      if (server.answering) queueMicrotask(() => this.answer());
    }
  }
  // Every mutation waiting; actions stay out until the test is over.
  answer() {
    const mutations = this.unanswered.filter(({ type }) => type === "Mutation");
    this.unanswered = this.unanswered.filter(({ type }) => type !== "Mutation");
    for (const { requestId, udfPath, args } of mutations) {
      if (server.refuses) {
        this.tell({ type: "MutationResponse", requestId, success: false, result: "refused", logLines: [] });
        continue;
      }
      if (udfPath.startsWith("things:add") || udfPath.startsWith("things.js:add")) server.things = [...server.things, args[0]!.name];
      this.tell({ type: "MutationResponse", requestId, success: true, result: null, ts: encoded(this.clock + 1), logLines: [] });
      this.transition();
    }
  }
  close() {
    this.readyState = 3;
    queueMicrotask(() => this.onclose?.({ code: 1000, reason: "" }));
  }
}

const KEY = lastSeenKey("chime", "V1", "user1", "things:list");
const stored = () => {
  const raw = localStorage.getItem(KEY);
  return raw === null ? null : (JSON.parse(raw) as string[]);
};

let client: SandboxConvexClient;
let shown: string[] | undefined;
let tap: (name: string) => Promise<unknown>;

function Page() {
  shown = useCachedQuery(list, {});
  const save = useMutation(add).withOptimisticUpdate((store, { name }) => {
    const now = store.getQuery(list, {});
    if (now !== undefined) store.setQuery(list, {}, [...now, name]);
  });
  tap = (name) => save({ name });
  return null;
}
function open(page = true) {
  const value = {
    token: `e30.${btoa(JSON.stringify({ sub: "user1|session1" }))}.sig`,
    appSlug: "chime",
    appVersion: "V1",
    app: client,
  } as unknown as GroveContextValue;
  const tree = (showPage: boolean) => (
    <GroveContext.Provider value={value}>
      <ConvexProvider client={client}>{showPage ? <Page /> : null}</ConvexProvider>
    </GroveContext.Provider>
  );
  const view = render(tree(page));
  return (showPage: boolean) => view.rerender(tree(showPage));
}
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("WebSocket", Deployment);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  run += 1;
  Object.assign(server, { things: ["a"], answering: true, refuses: false, socket: null });
  client = new SandboxConvexClient(`https://unsaved-${run}.convex.cloud`, { unsavedChangesWarning: false });
});
afterEach(async () => {
  cleanup();
  clearLastSeen();
  await client.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("a change the server never got is on screen, and is not what the next visit opens on", async () => {
  open();
  await waitFor(() => expect(shown).toEqual(["a"]));
  // The saved answer is still in its few seconds' wait when the tap lands.
  server.answering = false;
  act(() => void tap("b"));
  expect(shown).toEqual(["a", "b"]);
  await wait(LAST_SEEN_WRITE_MS + 100);
  expect(stored()).toEqual(["a"]);

  // Leaving the screen writes at once, and must not write the change either.
  act(() => void tap("c"));
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  expect(shown).toEqual(["a", "b", "c"]);
  expect(stored()).toEqual(["a"]);
});

test("once accepted, the change is stored, with no later answer to prompt it", async () => {
  open();
  await waitFor(() => expect(shown).toEqual(["a"]));
  server.answering = false;
  act(() => void tap("b"));
  await wait(LAST_SEEN_WRITE_MS + 100);
  expect(stored()).toEqual(["a"]);
  // Settling draws the page once more, and the write's wait starts there.
  await act(async () => server.socket!.answer());
  await wait(LAST_SEEN_WRITE_MS + 100);
  expect(shown).toEqual(["a", "b"]);
  expect(stored()).toEqual(["a", "b"]);
});

test("a refused change is undone on screen and never stored", async () => {
  open();
  await waitFor(() => expect(shown).toEqual(["a"]));
  Object.assign(server, { answering: false, refuses: true });
  let refused = false;
  act(() => void tap("b").catch(() => (refused = true)));
  await wait(LAST_SEEN_WRITE_MS + 100);
  act(() => server.socket!.answer());
  await wait(LAST_SEEN_WRITE_MS + 100);
  expect(refused).toBe(true);
  expect(shown).toEqual(["a"]);
  expect(stored()).toEqual(["a"]);
});

test("a page that always has something else in flight still stores its answers", async () => {
  open();
  await waitFor(() => expect(shown).toEqual(["a"]));
  server.answering = false;
  void client.action(slow, {}).catch(() => undefined);
  void client.mutation(touch, {}).catch(() => undefined);
  server.things = ["a", "from someone else"];
  act(() => server.socket!.transition());
  await wait(LAST_SEEN_WRITE_MS + 100);
  expect(client.connectionState().hasInflightRequests).toBe(true);
  expect(stored()).toEqual(["a", "from someone else"]);
});

test("coming back to the page while the change is still being saved shows it", async () => {
  const show = open();
  await waitFor(() => expect(shown).toEqual(["a"]));
  server.answering = false;
  act(() => void tap("b"));
  show(false);
  shown = undefined;
  // The first draw, before any answer from the server.
  vi.spyOn(client, "watchQuery").mockImplementation(() => ({ onUpdate: () => () => undefined, localQueryResult: () => undefined, journal: () => undefined }) as never);
  show(true);
  expect(shown).toEqual(["a", "b"]);
  expect(stored()).not.toEqual(["a", "b"]);
});

// Sentry and "Report a problem" hear of a failure nobody handled only through
// unhandled rejections. Vitest's own listener is set aside while this looks.
async function unhandledDuring(run: () => void) {
  vi.useRealTimers();
  const theirs = process.listeners("unhandledRejection");
  const seen: unknown[] = [];
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", (reason) => seen.push(reason));
  try {
    run();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  } finally {
    process.removeAllListeners("unhandledRejection");
    for (const listener of theirs) process.on("unhandledRejection", listener);
  }
  return seen.map(String);
}

test("a refused save the app ignores is still an unhandled rejection, and a caught one is not", async () => {
  open();
  await waitFor(() => expect(shown).toEqual(["a"]));
  server.refuses = true;
  const ignored = await unhandledDuring(() => void tap("b"));
  expect(ignored).toHaveLength(1);
  expect(ignored[0]).toContain("refused");
  expect(await unhandledDuring(() => void tap("c").catch(() => undefined))).toEqual([]);
});

test.each([
  ["accepted", false, ["a", "b"]],
  ["refused", true, ["a"]],
])("an %s save has settled, and its answer is in place, before its caller resumes", async (_name, refuses, answer) => {
  open();
  await waitFor(() => expect(shown).toEqual(["a"]));
  Object.assign(server, { answering: false, refuses });
  const order: string[] = [];
  let atCaller: unknown;
  client.unsaved.onSettled(() => order.push("settled"));
  act(() => {
    const caller = () => {
      order.push("caller");
      atCaller = [client.unsaved.has("things:list"), client.watchQuery(list, {}).localQueryResult()];
    };
    void tap("b").then(caller, caller);
  });
  await act(async () => {
    server.socket!.answer();
    setTimeout(() => order.push("next task"), 0);
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(order).toEqual(["settled", "caller", "next task"]);
  expect(atCaller).toEqual([false, answer]);
});

test("a listener that throws does not turn a good save into a failed one", async () => {
  open();
  await waitFor(() => expect(shown).toEqual(["a"]));
  client.unsaved.onSettled(() => {
    throw new Error("listener");
  });
  const saved = tap("b");
  await wait(10);
  await expect(saved).resolves.toBeNull();
  expect(console.error).toHaveBeenCalledWith(new Error("listener"));
});
