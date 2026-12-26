import {
  ConvexAuthProvider,
  useAuthActions,
  useAuthToken,
} from "@convex-dev/auth/react";
import {
  ConvexProviderWithAuth,
  ConvexReactClient,
  useConvexAuth,
  type Watch,
} from "convex/react";
import type { FunctionReference } from "convex/server";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { appSlugFromBase } from "../report/context";
import { ReportProvider } from "../report";
import { GroveUsage } from "../usage/GroveUsage";
import { SandboxConvexClient } from "../sandbox/client";
import { groveApi, type Me } from "./api";
import { clearLastSeen, dropWaitingLastSeen } from "./lastSeen";
import { reconnectOnReturn, trackSockets } from "./reconnect";
import { meFromToken, tokenIsUsable } from "./session";
import { suppressUnloadPrompts } from "./unloadPrompt";

// One provider gives an app both halves of the Grove contract:
//
//  - the Grove's Convex client, wrapped in ConvexAuthProvider, which owns the
//    sign-in session (tokens, refresh, sign-out) and answers live Grove
//    queries such as users.me and the roster;
//  - the app's own Convex client, wrapped in ConvexProviderWithAuth, which
//    is handed the Grove's JWT so the app deployment sees the same user.
//
// Served under /<slug> on the Grove's origin, the session storage is shared
// with the Grove sign-in page by construction; nothing here is origin-aware.

type SignIn = ReturnType<typeof useAuthActions>["signIn"];

export type GroveContextValue = {
  grove: ConvexReactClient;
  // The app's own client. In tutorial mode its sandbox keeps every write in
  // the browser (../sandbox); otherwise it is a plain ConvexReactClient.
  app: SandboxConvexClient;
  // The slug the app is registered under in Admin → Apps.
  appSlug: string;
  // The Grove deployment URL the session lives on, so the dev sign-in form
  // can say which Grove it is talking to.
  groveUrl: string;
  appName: string;
  // "V03.07", or "" for an app that passes no version. Part of the key a
  // last-seen answer is stored under (./useCachedQuery.ts).
  appVersion: string;
  // Where to send someone who isn't signed in. Relative by default: the
  // Grove owns /sign-in on this origin and returns to `next` afterwards.
  signInPath: string;
  isLoading: boolean;
  isAuthenticated: boolean;
  token: string | null;
  signIn: SignIn;
  signOut: () => Promise<void>;
  /** @internal */
  tokenRef: { current: string | null };
  /** @internal */
  waitForNewToken: (previous: string | null, timeoutMs: number) => Promise<string | null>;
};

/** @internal Exported for tests; not re-exported from the package entry. */
export const GroveContext = createContext<GroveContextValue | null>(null);

export function useGrove(): GroveContextValue {
  const value = useContext(GroveContext);
  if (value === null) {
    throw new Error("useGrove must be used inside <GroveProvider>");
  }
  return value;
}

export type GroveProviderProps = {
  // The Grove deployment URL (VITE_GROVE_CONVEX_URL). Must be exactly the
  // string the Grove itself uses: Convex Auth namespaces its token storage
  // by it.
  groveUrl: string;
  // This app's own deployment URL (VITE_CONVEX_URL).
  appUrl: string;
  appName: string;
  signInPath?: string;
  // "V03.07", from the app's src/app-version.ts. Problem reports name the
  // build they were filed from with it, so pass it here even when the
  // header already shows it through GroveShell.
  version?: string;
  // The slug the app is registered under in Admin → Apps. Defaults to the
  // first segment of Vite's base ("/sim/" → "sim"), which every app already
  // sets so the Grove can serve it under /<slug>. An app served at a path
  // other than its slug (grove.path in package.json) must pass it.
  appSlug?: string;
  children: ReactNode;
};

// Convex's client asks "Leave site?" whenever the page unloads with a
// request still out. In a Grove app that is nearly always a navigation the
// app itself started — the sign-in redirect, a long Onshape action still
// running when the Onshape panel reloads — and inside an iframe the prompt
// blocks the host page too: Cancel leaves the panel stuck. Off for both
// clients; a mutation lost to a closed tab is not worth that.
//
// A stored token the deployment accepts is kept until shortly before it
// expires. By default Convex swaps it for a new one straight after it is
// accepted, on every launch: an action and a mutation on the Grove for a
// token nobody needed. (It does not run the page's queries again: the backend
// sees the same person with the same claims.) What the swap did give was a
// token with the person's current role; useTokenFollowsAccount sees to that.
/** @internal Exported for tests. */
export const CLIENT_OPTIONS = { unsavedChangesWarning: false, initialAuthTokenReuse: true } as const;

// The Grove's client, which trades an expired token before connecting rather
// than after. Convex sends whatever token it is given first, so someone back
// after an hour (the life of a token) had their token refused, the socket
// dropped, and only then a new one fetched and a second socket opened, with
// both deployments' first answers waiting behind all of it.
/** @internal Exported for tests. */
export class GroveClient extends ConvexReactClient {
  private auth: Parameters<ConvexReactClient["setAuth"]> | null = null;

  override setAuth(...auth: Parameters<ConvexReactClient["setAuth"]>): void {
    this.auth = auth;
    this.authenticate(tokenIsUsable);
  }

  override clearAuth(): void {
    this.auth = null;
    super.clearAuth();
  }

  /** Trades the session's token for a new one now, without signing anyone out. */
  renewToken(): void {
    this.authenticate(() => false);
  }

  private authenticate(isGood: (token: string) => boolean): void {
    if (this.auth === null) return;
    const [fetchToken, ...listeners] = this.auth;
    super.setAuth(async (args) => {
      const token = await fetchToken(args);
      if (args.forceRefreshToken || typeof token !== "string" || isGood(token)) return token;
      try {
        return await fetchToken({ forceRefreshToken: true });
      } catch {
        // No network. The old token goes out once there is one, and if it is
        // refused Convex gets a new one itself.
        return token;
      }
    }, ...listeners);
  }
}

// @convex-dev/auth's own prompt, during a token refresh, has no option:
// stopped before it runs (./unloadPrompt.ts). On import, so it is in place
// before ConvexAuthProvider adds its listener.
suppressUnloadPrompts();

// Set by groveAppShell() in the app's vite.config.ts to the base the build
// is served under; "" in dev, and not defined at all in an app without the
// plugin.
declare const __GROVE_APP_SHELL__: string | undefined;

// How long after its load event a page has the connection to itself.
const PAGE_FIRST_MS = 5_000;

// Registers the service worker groveAppShell() put in the build, which
// keeps the app's own files on the device so a launch does not wait on the
// network for them. The worker's first act is to download the whole build,
// and an installed one is asked to fetch the current build, so both wait
// until this page has its data: a few seconds after it loaded, or when it
// leaves the screen, if that is sooner.
function registerAppShell() {
  const base = typeof __GROVE_APP_SHELL__ === "string" ? __GROVE_APP_SHELL__ : "";
  if (base === "" || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pageIsDone = () => {
    stop();
    // The text is appShellWorker.js's REFRESH.
    navigator.serviceWorker.controller?.postMessage("grove-shell:refresh");
    // No worker means launches go on using the network, as before.
    void navigator.serviceWorker.register(`${base}sw.js`, { scope: base }).catch(() => undefined);
  };
  const onHidden = () => {
    if (document.visibilityState === "hidden") pageIsDone();
  };
  const onLoad = () => {
    timer = setTimeout(pageIsDone, PAGE_FIRST_MS);
  };
  const stop = () => {
    clearTimeout(timer);
    window.removeEventListener("load", onLoad);
    document.removeEventListener("visibilitychange", onHidden);
  };
  document.addEventListener("visibilitychange", onHidden);
  if (document.readyState === "complete") onLoad();
  else window.addEventListener("load", onLoad, { once: true });
  return stop;
}

export function GroveProvider({
  groveUrl,
  appUrl,
  appName,
  signInPath = "/sign-in",
  version,
  appSlug = appSlugFromBase(import.meta.env.BASE_URL),
  children,
}: GroveProviderProps) {
  useEffect(registerAppShell, []);
  const clients = useMemo(() => {
    const groveSockets = trackSockets();
    const appSockets = trackSockets();
    const grove = new GroveClient(groveUrl, { ...CLIENT_OPTIONS, webSocketConstructor: groveSockets.webSocketConstructor });
    const app = new SandboxConvexClient(appUrl, { ...CLIENT_OPTIONS, webSocketConstructor: appSockets.webSocketConstructor });
    return { grove, app, connections: [{ client: grove, takeHung: groveSockets.takeHung }, { client: app, takeHung: appSockets.takeHung }] };
  }, [groveUrl, appUrl]);
  useEffect(() => reconnectOnReturn(clients.connections), [clients]);
  return (
    <ConvexAuthProvider client={clients.grove}>
      <GroveAuthCapture
        grove={clients.grove}
        app={clients.app}
        groveUrl={groveUrl}
        appName={appName}
        appSlug={appSlug}
        appVersion={version ?? ""}
        signInPath={signInPath}
      >
        <GroveReport app={appSlug} version={version}>
          <GroveUsageWhileSignedIn app={appSlug} />
          {children}
        </GroveReport>
      </GroveAuthCapture>
    </ConvexAuthProvider>
  );
}

// Sits inside the Grove's auth provider (so it can read the session) and
// outside the app's provider (so it can feed it).
function GroveAuthCapture({
  grove,
  app,
  groveUrl,
  appName,
  appSlug,
  appVersion,
  signInPath,
  children,
}: {
  grove: ConvexReactClient;
  app: SandboxConvexClient;
  groveUrl: string;
  appName: string;
  appSlug: string;
  appVersion: string;
  signInPath: string;
  children: ReactNode;
}) {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const token = useAuthToken();
  const { signIn, signOut: authSignOut } = useAuthActions();
  // What the last-seen cache holds is this person's; it goes when they do.
  const signOut = useCallback(async () => {
    clearLastSeen();
    await authSignOut();
  }, [authSignOut]);
  // Signed out in another tab, which cleared what was stored.
  useEffect(() => {
    if (token === null) dropWaitingLastSeen();
  }, [token]);

  // Kept current during render, not in an effect: the app client (a child)
  // runs its effects before this component's, and must see the token the
  // moment isAuthenticated flips.
  const tokenRef = useRef<string | null>(token);
  tokenRef.current = token;
  // Only a different token ends a wait. The app client, a child, can start
  // waiting in the same commit that first reads the stored token, before
  // this effect runs for that token; it must not be handed it as the new one.
  const waiters = useRef<{ previous: string | null; resolve: (token: string | null) => void }[]>([]);
  useEffect(() => {
    const pending = waiters.current;
    waiters.current = pending.filter((waiter) => waiter.previous === token);
    for (const waiter of pending) if (waiter.previous !== token) waiter.resolve(token);
  }, [token]);

  const waitForNewToken = useCallback(
    (previous: string | null, timeoutMs: number) =>
      new Promise<string | null>((resolve) => {
        if (tokenRef.current !== previous) {
          resolve(tokenRef.current);
          return;
        }
        const timer = setTimeout(() => {
          waiters.current = waiters.current.filter((waiter) => waiter !== entry);
          resolve(tokenRef.current);
        }, timeoutMs);
        const entry = {
          previous,
          resolve: (next: string | null) => {
            clearTimeout(timer);
            resolve(next);
          },
        };
        waiters.current.push(entry);
      }),
    [],
  );

  const value = useMemo<GroveContextValue>(
    () => ({
      grove,
      app,
      groveUrl,
      appName,
      appSlug,
      appVersion,
      signInPath,
      isLoading,
      isAuthenticated,
      token,
      signIn,
      signOut,
      tokenRef,
      waitForNewToken,
    }),
    [grove, app, groveUrl, appName, appSlug, appVersion, signInPath, isLoading, isAuthenticated, token, signIn, signOut, waitForNewToken],
  );

  return (
    <GroveContext.Provider value={value}>
      <ConvexProviderWithAuth client={app} useAuth={useGroveTokenBridge}>
        {children}
      </ConvexProviderWithAuth>
    </GroveContext.Provider>
  );
}

// How long the app client waits for the Grove to produce a new token before
// going on with the one it has.
const TOKEN_WAIT_MS = 8000;

// What ConvexProviderWithAuth asks of an identity provider: loading state,
// signed-in state, and a way to get the current (or a fresh) token. The
// Grove's provider rotates the JWT before it expires, so "fresh" usually
// means "the one we already have"; when the app deployment rejects a token,
// wait briefly for the rotation to land.
//
// The app client does not wait for the Grove's deployment to confirm the
// session before it starts. A token already on the device (someone coming
// back to the app) is handed over as soon as it is read, so the app's
// sign-in and its first queries leave in one message, at the same moment
// the Grove's client is doing its own handshake. Waiting for the Grove
// first put two more round trips in front of every page load. The app
// deployment verifies the token itself either way, and once the Grove has
// answered, its answer is the one that counts: a refused session is signed
// out here too.
/** @internal Exported for tests; not re-exported from the package entry. */
export function useGroveTokenBridge() {
  const { isLoading, isAuthenticated, token, tokenRef, waitForNewToken } = useGrove();
  // The token the app client was last given.
  const handed = useRef<string | null>(null);
  const nextToken = useCallback(
    async (forceRefreshToken: boolean) => {
      const current = tokenRef.current;
      if (forceRefreshToken) {
        // The Grove may already have rotated the one the app client had.
        // Waiting for another would take the whole of TOKEN_WAIT_MS.
        if (current !== null && handed.current !== null && current !== handed.current) return current;
        return await waitForNewToken(current, TOKEN_WAIT_MS);
      }
      // A stored token past its expiry would only be refused, and the
      // refusal costs a dropped socket. The Grove's client is already
      // trading it for a new one, so wait for that instead. Convex holds the
      // app's queries until this resolves.
      if (current !== null && !tokenIsUsable(current)) {
        return await waitForNewToken(current, TOKEN_WAIT_MS);
      }
      return current;
    },
    [tokenRef, waitForNewToken],
  );
  const fetchAccessToken = useCallback(
    async ({ forceRefreshToken }: { forceRefreshToken: boolean }) => {
      handed.current = await nextToken(forceRefreshToken);
      return handed.current;
    },
    // Deliberately stable across a token rotation, which is why `token` is not
    // a dependency. ConvexProviderWithAuth keeps this callback in an effect's
    // dependencies, so re-creating it tears that effect down, and the cleanup
    // reports the app client unauthenticated until the app deployment has
    // verified the new token — every page behind RequireSignedIn unmounts and
    // remounts in that window, losing its state. Nothing needs the rotation
    // pushed: tokenRef is kept current during render, and Convex's own client
    // schedules a forceRefreshToken refetch before the JWT expires, which
    // waitForNewToken answers with the rotated token. Sign-out and sign-in
    // still flip isAuthenticated, which re-runs Convex's effect as it should.
    [nextToken],
  );
  // While the Grove is still making up its mind, a stored token stands in
  // for its answer. Both values are the same before and after the Grove
  // confirms, so confirming re-runs nothing.
  const hasSession = isAuthenticated || (isLoading && token !== null);
  const stillLoading = isLoading && token === null;
  return useMemo(
    () => ({ isLoading: stillLoading, isAuthenticated: hasSession, fetchAccessToken }),
    [stillLoading, hasSession, fetchAccessToken],
  );
}

// What a token says about a person was true when it was issued, and the apps'
// deployments go by it. So when the Grove's live answer says something else
// (someone was made a lead, or archived), the token is traded for a new one,
// which both deployments then get. Once per answer: a Grove that keeps
// issuing a token that disagrees with its own answer is not asked for ever.
function useTokenFollowsAccount() {
  const { grove, app, tokenRef, waitForNewToken } = useGrove();
  const renewedFor = useRef<string | null>(null);
  return useCallback(
    (me: Me | null) => {
      const token = tokenRef.current;
      const claimed = meFromToken(token);
      if (me === null || claimed === null || claimed._id !== me._id || !(grove instanceof GroveClient)) return;
      const say = (who: Me) => [who.role, who.effectiveRole ?? who.role, who.status ?? "active"].join(" ");
      if (say(me) === say(claimed) || renewedFor.current === say(me)) return;
      renewedFor.current = say(me);
      grove.renewToken();
      void waitForNewToken(token, TOKEN_WAIT_MS).then((next) => {
        if (next !== null && next !== token) app.sendNewToken();
      });
    },
    [grove, app, tokenRef, waitForNewToken],
  );
}

// Problem reports go to the Grove through its client, tagged with the
// signed-in account. users.me is the same query RequireSignedIn and
// GroveShell read, and the Convex client shares one subscription between
// identical watches, so this costs nothing on the wire.
//
// Watched directly rather than through useGroveQuery, which rethrows a
// query error: this sits above every app's routes and error boundaries,
// and a failed lookup that only feeds Sentry's user field must never take
// the whole app down with it.
// Page views and useGroveEvent, counted by the Grove while someone is
// signed in (see ../usage).
function GroveUsageWhileSignedIn({ app }: { app: string }) {
  const { grove, isAuthenticated } = useGrove();
  return <GroveUsage client={grove} app={app} enabled={isAuthenticated} />;
}

function GroveReport({
  app,
  version,
  children,
}: {
  app: string;
  version?: string;
  children: ReactNode;
}) {
  const { grove, isAuthenticated } = useGrove();
  const [me, setMe] = useState<{ id: string; role?: string } | null>(null);
  const followAccount = useTokenFollowsAccount();
  useEffect(() => {
    if (!isAuthenticated) {
      setMe(null);
      return;
    }
    const watch = (grove.watchQuery as (q: unknown, a: unknown) => Watch<Me | null>)(
      groveApi.users.me,
      {},
    );
    const read = () => {
      try {
        const value = watch.localQueryResult();
        if (value === undefined) return;
        followAccount(value);
        setMe((current) => {
          const next = value === null ? null : { id: value._id, role: value.effectiveRole ?? value.role };
          return current?.id === next?.id && current?.role === next?.role ? current : next;
        });
      } catch {
        // No user tag on Sentry events is the whole cost of a failure here.
      }
    };
    read();
    return watch.onUpdate(read);
  }, [grove, isAuthenticated, followAccount]);
  return (
    <ReportProvider client={grove} app={app} version={version} user={me}>
      {children}
    </ReportProvider>
  );
}

// Subscribe to a Grove (not app) query. Mirrors convex/react's useQuery but
// against the Grove client, which is not the one in React context here.
export function useGroveQuery<Args extends Record<string, unknown>, Ret>(
  query: FunctionReference<"query", "public", Args, Ret>,
  args: Args | "skip",
): Ret | undefined {
  const { grove } = useGrove();
  const [state, setState] = useState<{ value?: Ret; error?: Error }>({});
  const argsKey = args === "skip" ? "skip" : JSON.stringify(args);
  useEffect(() => {
    if (args === "skip") {
      setState({});
      return;
    }
    // The generic signature wants a tuple type the SDK can't name for an
    // arbitrary reference; the call is the same as convex/react's useQuery.
    const watch = (grove.watchQuery as (q: unknown, a: unknown) => Watch<Ret>)(query, args);
    const read = () => {
      try {
        setState({ value: watch.localQueryResult() });
      } catch (error) {
        setState({ error: error instanceof Error ? error : new Error(String(error)) });
      }
    };
    read();
    return watch.onUpdate(read);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grove, query, argsKey]);
  if (state.error !== undefined) {
    throw state.error;
  }
  return state.value;
}
