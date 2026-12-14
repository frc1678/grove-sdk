import { act, cleanup, render } from "@testing-library/react";
import { ConvexProviderWithAuth, ConvexReactClient, useQuery } from "convex/react";
import { anyApi } from "convex/server";
import { afterEach, describe, expect, test } from "vitest";
import { CLIENT_OPTIONS, GroveContext, useGroveTokenBridge, type GroveContextValue } from "./provider";

// RequireSignedIn mounts a returning person's pages before any deployment
// has answered. What makes that safe is an ordering inside Convex's client:
// the token goes out before the first query, and while the token is being
// waited for nothing goes out at all. These tests hold the real client to
// that over a fake socket, so a Convex upgrade that changes the order fails
// here rather than as pages that briefly run signed out.

type Sent = { type: string; [key: string]: unknown };

function fakeSocket() {
  const sent: Sent[] = [];
  class FakeSocket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = 0;
    onopen: (() => void) | null = null;
    onclose: ((event: unknown) => void) | null = null;
    onerror: (() => void) | null = null;
    onmessage: (() => void) | null = null;
    constructor() {
      setTimeout(() => {
        this.readyState = 1;
        this.onopen?.();
      }, 0);
    }
    send(data: string) {
      sent.push(JSON.parse(data) as Sent);
    }
    close() {
      this.readyState = 3;
    }
  }
  return { sent, FakeSocket: FakeSocket as unknown as typeof WebSocket };
}

function jwt(expiresInSeconds: number) {
  const payload = btoa(JSON.stringify({ sub: "u1|s1", iat: 0, exp: Math.floor(Date.now() / 1000) + expiresInSeconds }));
  return `e30.${payload.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.sig`;
}

function Page() {
  useQuery(anyApi.events!.upcoming!, {});
  return null;
}

function harness(token: string) {
  const { sent, FakeSocket } = fakeSocket();
  const client = new ConvexReactClient("https://example-test-123.convex.cloud", {
    ...CLIENT_OPTIONS,
    webSocketConstructor: FakeSocket,
  });
  const tokenRef: { current: string | null } = { current: token };
  const waiters: Array<(token: string | null) => void> = [];
  const value = {
    // The Grove has not answered yet.
    isLoading: true,
    isAuthenticated: false,
    token,
    tokenRef,
    waitForNewToken: () => new Promise<string | null>((resolve) => waiters.push(resolve)),
  } as unknown as GroveContextValue;
  render(
    <GroveContext.Provider value={value}>
      <ConvexProviderWithAuth client={client} useAuth={useGroveTokenBridge}>
        <Page />
      </ConvexProviderWithAuth>
    </GroveContext.Provider>,
  );
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
  return {
    sent,
    settle,
    arrive(next: string) {
      tokenRef.current = next;
      for (const resolve of waiters.splice(0)) resolve(next);
    },
    // Unmount first: Convex's effect cleanup talks to the client.
    close: () => {
      cleanup();
      void client.close();
    },
  };
}

afterEach(cleanup);

describe("the app client, before the Grove has answered", () => {
  test("sends the stored token ahead of the page's first query", async () => {
    const token = jwt(3600);
    const { sent, settle, close } = harness(token);
    await settle();

    const types = sent.map((message) => message.type);
    const authenticate = types.indexOf("Authenticate");
    const firstQueries = sent.findIndex(
      (message) => message.type === "ModifyQuerySet" && (message.modifications as unknown[]).length > 0,
    );
    expect(authenticate).toBeGreaterThan(-1);
    expect(firstQueries).toBeGreaterThan(authenticate);
    expect(sent[authenticate]!.value).toBe(token);
    close();
  });

  test("holds everything while an expired token is being replaced", async () => {
    const { sent, settle, arrive, close } = harness(jwt(-60));
    await settle();
    // Not the expired token, and not the query without one.
    expect(sent.filter((message) => message.type === "Authenticate")).toEqual([]);
    expect(
      sent.filter((message) => message.type === "ModifyQuerySet" && (message.modifications as unknown[]).length > 0),
    ).toEqual([]);

    const fresh = jwt(3600);
    arrive(fresh);
    await settle();
    const authenticate = sent.findIndex((message) => message.type === "Authenticate");
    const firstQueries = sent.findIndex(
      (message) => message.type === "ModifyQuerySet" && (message.modifications as unknown[]).length > 0,
    );
    expect(sent[authenticate]!.value).toBe(fresh);
    expect(firstQueries).toBeGreaterThan(authenticate);
    close();
  });
});
