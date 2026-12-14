import { describe, expect, test } from "vitest";
import { readTokenClaims, tokenIsUsable, TOKEN_EXPIRY_LEEWAY_MS } from "./session";

function jwt(claims: Record<string, unknown>) {
  const bytes = new TextEncoder().encode(JSON.stringify(claims));
  const payload = btoa(String.fromCharCode(...bytes));
  return `e30.${payload.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.sig`;
}

describe("readTokenClaims", () => {
  test("reads expiry, subject and status", () => {
    expect(readTokenClaims(jwt({ exp: 100, sub: "u|s", status: "pending", name: "Zoë ✓" }))).toEqual({
      exp: 100,
      sub: "u|s",
      status: "pending",
    });
  });

  test("ignores a status outside the vocabulary", () => {
    expect(readTokenClaims(jwt({ status: "banned" }))?.status).toBeUndefined();
  });

  test("anything that is not a JWT reads as nothing", () => {
    expect(readTokenClaims(null)).toBeNull();
    expect(readTokenClaims("token-1")).toBeNull();
    expect(readTokenClaims("a.%%%.c")).toBeNull();
  });
});

describe("tokenIsUsable", () => {
  const now = 1_000_000_000;
  test("until just before it expires", () => {
    expect(tokenIsUsable(jwt({ exp: now / 1000 + 60 }), now)).toBe(true);
    expect(tokenIsUsable(jwt({ exp: now / 1000 - 1 }), now)).toBe(false);
    expect(tokenIsUsable(jwt({ exp: (now + TOKEN_EXPIRY_LEEWAY_MS - 1000) / 1000 }), now)).toBe(false);
  });

  test("a token the browser cannot read is left for the server to judge", () => {
    expect(tokenIsUsable("opaque", now)).toBe(true);
  });
});
