import type { Me, Role, Status } from "./api";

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
  name?: string;
  email?: string;
  role?: Role;
  effectiveRole?: Role;
  picture?: string;
};

const ROLES: readonly string[] = ["student", "lead", "coach", "admin"];

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function asRole(value: unknown): Role | undefined {
  return typeof value === "string" && ROLES.includes(value) ? (value as Role) : undefined;
}

export function readTokenClaims(token: string | null): TokenClaims | null {
  if (token === null) return null;
  const payload = token.split(".")[1];
  if (payload === undefined) return null;
  try {
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const claims: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof claims !== "object" || claims === null) return null;
    const { exp, sub, status, name, email, role, effectiveRole, picture } = claims as Record<string, unknown>;
    return {
      exp: typeof exp === "number" ? exp : undefined,
      sub: typeof sub === "string" ? sub : undefined,
      status: status === "active" || status === "pending" || status === "archived" ? status : undefined,
      name: text(name),
      email: text(email),
      role: asRole(role),
      effectiveRole: asRole(effectiveRole),
      picture: text(picture),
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

// The account as the token describes it, in the shape of `users.me`, for
// the moment between a page mounting and `users.me` arriving. The Grove
// writes these claims from the same account when it issues the token, so
// they are at most one token lifetime behind. `_creationTime` is not in
// the token and reads 0.
export function meFromToken(token: string | null): Me | null {
  const claims = readTokenClaims(token);
  const userId = claims?.sub?.split("|")[0];
  if (claims === null || userId === undefined || userId === "") return null;
  return {
    _id: userId,
    _creationTime: 0,
    name: claims.name,
    email: claims.email,
    role: claims.role,
    effectiveRole: claims.effectiveRole ?? claims.role,
    status: claims.status,
    picture: claims.picture,
  };
}
