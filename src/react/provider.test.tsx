import { render } from "@testing-library/react";
import { ConvexReactClient } from "convex/react";
import { describe, expect, test, vi } from "vitest";
import { CLIENT_OPTIONS, GroveContext, useGroveTokenBridge, type GroveContextValue } from "./provider";

// ConvexProviderWithAuth holds fetchAccessToken in an effect's dependencies.
// If it changes identity when the Grove rotates its JWT, the effect's cleanup
// reports the app client unauthenticated until the new token is verified, and
// every page behind RequireSignedIn unmounts. It must stay stable.

type Auth = ReturnType<typeof useGroveTokenBridge>;

// A JWT-shaped token with the given expiry; the signature is never read.
function jwt(expiresInSeconds: number, extra: Record<string, unknown> = {}) {
  const payload = { sub: "user1|session1", exp: Math.floor(Date.now() / 1000) + expiresInSeconds, ...extra };
  return `e30.${btoa(JSON.stringify(payload)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.sig`;
}

function harness(grove: { isLoading: boolean; isAuthenticated: boolean } = { isLoading: false, isAuthenticated: true }, first: string | null = "token-1") {
  const tokenRef: { current: string | null } = { current: first };
  const seen: Auth[] = [];
  const waits: Array<{ previous: string | null; resolve: (token: string | null) => void }> = [];
  const waitForNewToken = (previous: string | null) =>
    grove.isLoading
      ? new Promise<string | null>((resolve) => waits.push({ previous, resolve }))
      : Promise.resolve(tokenRef.current);

  const value = (token: string | null): GroveContextValue =>
    ({
      grove: {},
      app: {},
      appName: "Test",
      signInPath: "/sign-in",
      isLoading: grove.isLoading,
      isAuthenticated: grove.isAuthenticated,
      token,
      signIn: async () => ({ signingIn: false }),
      signOut: async () => {},
      tokenRef,
      waitForNewToken,
    }) as unknown as GroveContextValue;

  function Probe() {
    seen.push(useGroveTokenBridge());
    return null;
  }

  const { rerender } = render(
    <GroveContext.Provider value={value(first)}>
      <Probe />
    </GroveContext.Provider>,
  );

  return {
    seen,
    waits,
    settle(next: { isLoading: boolean; isAuthenticated: boolean }, token: string | null = tokenRef.current) {
      grove = next;
      tokenRef.current = token;
      rerender(
        <GroveContext.Provider value={value(token)}>
          <Probe />
        </GroveContext.Provider>,
      );
    },
    rotate(token: string) {
      tokenRef.current = token;
      rerender(
        <GroveContext.Provider value={value(token)}>
          <Probe />
        </GroveContext.Provider>,
      );
    },
  };
}

describe("useGroveTokenBridge", () => {
  test("keeps fetchAccessToken's identity when the token rotates", () => {
    const { seen, rotate } = harness();
    rotate("token-2");
    rotate("token-3");

    expect(seen.length).toBeGreaterThan(1);
    for (const auth of seen) {
      expect(auth.fetchAccessToken).toBe(seen[0]!.fetchAccessToken);
      // The whole auth object too: it is what ConvexProviderWithAuth reads.
      expect(auth).toBe(seen[0]!);
    }
  });

  test("still returns the newest token after a rotation", async () => {
    const { seen, rotate } = harness();
    const fetchAccessToken = seen[0]!.fetchAccessToken;
    expect(await fetchAccessToken({ forceRefreshToken: false })).toBe("token-1");

    rotate("token-2");
    expect(await fetchAccessToken({ forceRefreshToken: false })).toBe("token-2");
    expect(await fetchAccessToken({ forceRefreshToken: true })).toBe("token-2");
  });
});

test("a token refused after the Grove has already replaced it is not waited out", async () => {
  // isLoading makes this harness's waits hang until they are resolved.
  const { seen, waits, settle } = harness({ isLoading: true, isAuthenticated: false }, jwt(3600));
  const { fetchAccessToken } = seen.at(-1)!;
  await fetchAccessToken({ forceRefreshToken: false });
  const rotated = jwt(7200);
  settle({ isLoading: true, isAuthenticated: false }, rotated);
  expect(await fetchAccessToken({ forceRefreshToken: true })).toBe(rotated);
  expect(waits).toHaveLength(0);
});

describe("useGroveTokenBridge before the Grove has answered", () => {
  test("a stored token signs the app client in without waiting for the Grove", async () => {
    const token = jwt(3600);
    const { seen, settle } = harness({ isLoading: true, isAuthenticated: false }, token);
    expect(seen.at(-1)).toMatchObject({ isLoading: false, isAuthenticated: true });
    expect(await seen.at(-1)!.fetchAccessToken({ forceRefreshToken: false })).toBe(token);

    // The Grove confirming changes nothing the app client can see, so
    // Convex's effect does not run again and nothing remounts.
    const before = seen.at(-1);
    settle({ isLoading: false, isAuthenticated: true });
    expect(seen.at(-1)).toBe(before);
  });

  test("no stored token is still loading", () => {
    const { seen } = harness({ isLoading: true, isAuthenticated: false }, null);
    expect(seen.at(-1)).toMatchObject({ isLoading: true, isAuthenticated: false });
  });

  test("the Grove refusing the session signs the app client out", () => {
    const { seen, settle } = harness({ isLoading: true, isAuthenticated: false }, jwt(3600));
    settle({ isLoading: false, isAuthenticated: false }, null);
    expect(seen.at(-1)).toMatchObject({ isLoading: false, isAuthenticated: false });
  });

  test("an expired stored token is not sent: the app waits for its replacement", async () => {
    const expired = jwt(-60);
    const { seen, waits } = harness({ isLoading: true, isAuthenticated: false }, expired);
    expect(seen.at(-1)).toMatchObject({ isLoading: false, isAuthenticated: true });

    let got: string | null | undefined;
    void seen.at(-1)!.fetchAccessToken({ forceRefreshToken: false }).then((value) => {
      got = value;
    });
    await Promise.resolve();
    expect(got).toBeUndefined();
    expect(waits).toHaveLength(1);
    expect(waits[0]!.previous).toBe(expired);

    const fresh = jwt(3600);
    waits[0]!.resolve(fresh);
    await vi.waitFor(() => expect(got).toBe(fresh));
  });
});

describe("CLIENT_OPTIONS", () => {
  // The option is spelled the way the installed Convex reads it: a client
  // built with it registers no "Leave site?" handler at all. Without it,
  // the first use of the client adds one.
  test("leaves no beforeunload handler on the page", () => {
    const add = vi.spyOn(window, "addEventListener");
    // A socket that never connects: the test is about the handler, not the
    // network, and a real one fails on CI after the test has finished.
    class QuietSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = 0;
      onopen = null;
      onclose = null;
      onerror = null;
      onmessage = null;
      send() {}
      close() {
        this.readyState = 3;
      }
    }
    const client = new ConvexReactClient("https://example-test-123.convex.cloud", {
      ...CLIENT_OPTIONS,
      webSocketConstructor: QuietSocket as unknown as typeof WebSocket,
    });
    // The connection, and the handler with it, is made on first use.
    client.connectionState();
    expect(add.mock.calls.map(([type]) => type)).not.toContain("beforeunload");
    add.mockRestore();
    // Not awaited: Convex waits for a close event this socket never sends.
    void client.close();
  });
});
