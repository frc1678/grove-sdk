import { useConvexAuth } from "convex/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { groveApi, type Me } from "./api";
import { DevSignIn } from "./DevSignIn";
import { useGrove, useGroveQuery } from "./provider";
import { meFromToken, readTokenClaims, tokenIsUsable } from "./session";
import { leaveQuietly } from "./unloadPrompt";

// The signed-in Grove account (users.me), or null when signed out. Until
// users.me has loaded, a page that mounted on a stored session (see
// RequireSignedIn) gets the account as the token describes it, so nothing
// inside the gate ever sees "no account yet".
export function useMe(): Me | null | undefined {
  const { isLoading, isAuthenticated, token } = useGrove();
  const live = useLiveMe();
  const claimed = useMemo(() => meFromToken(token), [token]);
  if (live !== undefined) return live;
  return (isLoading || isAuthenticated) && claimed !== null ? claimed : undefined;
}

function useLiveMe(): Me | null | undefined {
  const { isAuthenticated } = useGrove();
  return useGroveQuery(groveApi.users.me, isAuthenticated ? {} : "skip");
}

export function groveSignInUrl(signInPath: string, next?: string): string {
  const target =
    next ?? `${window.location.pathname}${window.location.search}${window.location.hash}`;
  return `${signInPath}?next=${encodeURIComponent(target)}`;
}

// How long the app client may report itself unauthenticated, after having
// been authenticated, before the guard believes it. A token rotation or a
// dropped websocket makes that state flicker for a moment; treating the
// flicker as a failure would unmount every page and lose its state.
export const AUTH_PROBLEM_DELAY_MS = 3000;

// Gate for everything behind sign-in. Signed-out visitors go to the Grove's
// sign-in page (same origin in production) and come back afterwards. In
// dev, where the app runs on its own localhost origin and can't share the
// Grove's session, a local sign-in form talks to the Grove deployment
// directly. Pending and archived accounts see a holding page instead of
// throwing on every query.
//
// Someone coming back with a session on the device is let straight in:
// children mount as soon as the stored token is read, before either
// deployment has answered. That is safe because of the order things happen
// in, not because anything is skipped. The app client is given the token
// before any child subscribes (ConvexProviderWithAuth's first effect), it
// holds every query and mutation until the token has gone out, and the app
// deployment still verifies it. So a page's `useQuery` is `undefined` a
// little longer than it used to be and is never run signed out. The gate
// used to hold a spinner through three round trips in a row (the Grove
// confirming the session, `users.me`, the app confirming the token) before
// a page could even ask for its data.
//
// `when` says how much has to be known before children mount:
//
//   "session"   (default) a stored token that has not expired. Everything a
//               page reads from the SDK is usable from its first render.
//   "stored"    any stored token, even an expired one that the Grove is in
//               the middle of replacing. For an app that draws something
//               useful before any data arrives (a cached first screen):
//               `useGrove().token` may be expired for a moment, and the
//               app's queries wait for the replacement.
//   "verified"  the old gate: the Grove has confirmed the session,
//               `users.me` has loaded, and the app's deployment has
//               accepted the token. For an app that manages its own view
//               of whether the backend can be reached.
export function RequireSignedIn({
  children,
  loading,
  pending,
  when = "session",
}: {
  children: ReactNode;
  loading?: ReactNode;
  pending?: (status: "pending" | "archived") => ReactNode;
  when?: "session" | "stored" | "verified";
}) {
  const { isLoading, isAuthenticated, token, signInPath } = useGrove();
  // The app client's own view: it only counts as signed in once the app
  // deployment has verified the Grove's token.
  const appAuth = useConvexAuth();
  const me = useLiveMe();
  const isDev = import.meta.env.DEV;
  const usable = useMemo(() => token !== null && tokenIsUsable(token), [token]);
  const claimedStatus = useMemo(() => readTokenClaims(token)?.status, [token]);

  // Set during render, like the provider's tokenRef, so a rotation that lands
  // between renders can't be read as a first-ever failure.
  const wasAppAuthenticated = useRef(false);
  if (appAuth.isAuthenticated) wasAppAuthenticated.current = true;
  const [authProblem, setAuthProblem] = useState(false);

  useEffect(() => {
    if (!isLoading && !isAuthenticated && !isDev) {
      leaveQuietly(() => window.location.replace(groveSignInUrl(signInPath)));
    }
  }, [isLoading, isAuthenticated, isDev, signInPath]);

  useEffect(() => {
    if (appAuth.isAuthenticated || appAuth.isLoading || !wasAppAuthenticated.current) {
      setAuthProblem(false);
      return;
    }
    const timer = setTimeout(() => setAuthProblem(true), AUTH_PROBLEM_DELAY_MS);
    return () => clearTimeout(timer);
  }, [appAuth.isAuthenticated, appAuth.isLoading]);

  // The Grove has answered and the answer is no.
  if (!isLoading && !isAuthenticated) {
    return isDev ? <DevSignIn /> : <>{loading ?? <Spinner />}</>;
  }
  // Nothing on the device to go on yet (the token is still being read, or
  // this is the moment after signing in).
  if (token === null) {
    return <>{loading ?? <Spinner />}</>;
  }
  // The Grove has not answered yet: whether the stored token is enough
  // depends on what the app asked for.
  if (isLoading && (when === "verified" || (when === "session" && !usable))) {
    return <>{loading ?? <Spinner />}</>;
  }
  if (when === "verified" && (me === undefined || appAuth.isLoading)) {
    return <>{loading ?? <Spinner />}</>;
  }
  // The live account once it has loaded; until then, what the Grove wrote
  // into the token, which is also what every deployment will enforce. A
  // token that doesn't say waits for the account, as this gate always did.
  const status = me === undefined ? claimedStatus : me?.status;
  if (me === undefined && status === undefined) {
    return <>{loading ?? <Spinner />}</>;
  }
  if (status === "pending" || status === "archived") {
    return <>{pending ? pending(status) : <PendingScreen status={status} />}</>;
  }
  // A first-ever rejection is a real problem and says so at once. Once the app
  // deployment has accepted the token, a later `false` is a rotation until it
  // has persisted for AUTH_PROBLEM_DELAY_MS, and children stay mounted.
  if (
    !appAuth.isLoading &&
    !appAuth.isAuthenticated &&
    (!wasAppAuthenticated.current || authProblem)
  ) {
    return <AuthProblem />;
  }
  return <>{children}</>;
}

export function Spinner() {
  return (
    <div className="flex min-h-svh items-center justify-center text-muted-foreground">
      <span
        className="size-6 animate-spin rounded-full border-2 border-current border-t-transparent"
        aria-label="Loading"
      />
    </div>
  );
}

// Signed in to the Grove, but this app's deployment rejected the token —
// almost always GROVE_SITE_URL pointing at a different Grove.
function AuthProblem() {
  const { appName, signOut } = useGrove();
  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4">
      <div className="w-full max-w-sm rounded-xl border bg-card p-6 text-center text-card-foreground shadow-sm">
        <h1 className="text-lg font-semibold">{appName} could not verify your sign-in</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          You are signed in to the Grove, but this app's backend did not accept the
          session. Try signing out and back in; if it persists, tell a lead.
        </p>
        <button
          type="button"
          className="mt-4 text-sm underline underline-offset-4"
          onClick={() => void signOut()}
        >
          Sign out
        </button>
      </div>
    </div>
  );
}

export function PendingScreen({ status }: { status: "pending" | "archived" }) {
  const { signOut } = useGrove();
  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4">
      <div className="w-full max-w-sm rounded-xl border bg-card p-6 text-center text-card-foreground shadow-sm">
        <h1 className="text-lg font-semibold">
          {status === "pending" ? "Account pending approval" : "Account archived"}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {status === "pending"
            ? "A lead or coach will approve your account on the Grove. Check back soon."
            : "This account is no longer active. Ask a coach if that's a mistake."}
        </p>
        <button
          type="button"
          className="mt-4 text-sm underline underline-offset-4"
          onClick={() => void signOut()}
        >
          Sign out
        </button>
      </div>
    </div>
  );
}
