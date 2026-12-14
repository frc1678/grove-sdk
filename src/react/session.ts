import type { Status } from "./api";

// What the browser can read off the Grove's JWT without asking anyone. The
// signature is not checked here and nothing is authorized by it: every
// deployment verifies the token itself. This only lets the page decide what
// to draw before the first round trip comes back.
export type TokenClaims = {
  // Seconds since the epoch, as in the JWT.
  exp?: number;
  // "<userId>|<sessionId>", as Convex Auth writes it.
  sub?: string;
  status?: Status;
};

export function readTokenClaims(token: string | null): TokenClaims | null {
  if (token === null) return null;
  const payload = token.split(".")[1];
  if (payload === undefined) return null;
  try {
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const claims: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof claims !== "object" || claims === null) return null;
    const { exp, sub, status } = claims as Record<string, unknown>;
    return {
      exp: typeof exp === "number" ? exp : undefined,
      sub: typeof sub === "string" ? sub : undefined,
      status: status === "active" || status === "pending" || status === "archived" ? status : undefined,
    };
  } catch {
    return null;
  }
}

// A token this close to its expiry would likely be refused by the time it
// arrived, so it is treated as already expired.
export const TOKEN_EXPIRY_LEEWAY_MS = 5000;

// Whether a deployment would still accept the token. One the browser cannot
// read is sent anyway: the server is the judge, this only saves a refusal.
export function tokenIsUsable(token: string, nowMs: number = Date.now()): boolean {
  const exp = readTokenClaims(token)?.exp;
  return exp === undefined || exp * 1000 - TOKEN_EXPIRY_LEEWAY_MS > nowMs;
}
