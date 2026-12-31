// Sentry, for the half of a problem report nobody can type: the errors
// that happened with no one watching, and a replay of the minute before a
// report was filed.
//
// Loaded with import() and only once the Grove has answered with a DSN, so
// an app on a Grove with no Sentry project — every local dev deployment,
// for a start — never downloads a byte of it.
//
// Even then it waits for the page to settle. Starting a replay copies the
// whole page and its styles in one go, which holds an old phone still for a
// tenth of a second on a small page and a third of one on a long table, and
// the DSN arrives at the same moment as the app's own first data. The wait
// ends early for the two things Sentry is here for: an uncaught error, and
// a report being sent. Uncaught errors from before it started are kept and
// handed over when it does; the replay itself begins only then.

type Sentry = typeof import("./sentryBrowser");
type Options = { dsn: string; app: string; version?: string; environment: string };

// How long after the DSN arrives Sentry may start, and how long after that
// it goes on looking for a moment when the page is idle.
export const SENTRY_START_DELAY_MS = 5000;
const IDLE_TIMEOUT_MS = 5000;

// The share of visits whose page loads are timed.
export const TRACES_SAMPLE_RATE = 0.2;

let sentry: Sentry | null = null;
let options: Options | null = null;
let starting: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
// Set before init finishes (users.me often resolves first), applied once
// it has.
let pendingUser: { id: string; role?: string } | null = null;

const MAX_EARLY_ERRORS = 10;
let earlyErrors: { error: unknown; type: string }[] = [];

function keepEarly(error: unknown, type: string): void {
  if (earlyErrors.length < MAX_EARLY_ERRORS) earlyErrors.push({ error, type });
  if (options !== null) void start();
}
const onEarlyError = (event: ErrorEvent) => keepEarly(event.error ?? event.message, "onerror");
const onEarlyRejection = (event: PromiseRejectionEvent) => keepEarly(event.reason, "onunhandledrejection");

// At import, for the errors of the very first render.
if (typeof window !== "undefined") {
  window.addEventListener("error", onEarlyError);
  window.addEventListener("unhandledrejection", onEarlyRejection);
}

export function initGroveSentry(next: Options): void {
  if (options !== null) return;
  options = next;
  if (earlyErrors.length > 0) {
    void start();
    return;
  }
  timer = setTimeout(() => {
    // Safari has no requestIdleCallback; the delay alone has to do there.
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(() => void start(), { timeout: IDLE_TIMEOUT_MS });
    } else {
      void start();
    }
  }, SENTRY_START_DELAY_MS);
}

// Never rejects: the app does not depend on Sentry. A download that failed
// is tried again by the next error or report.
function start(): Promise<void> {
  if (options === null) return Promise.resolve();
  clearTimeout(timer);
  starting ??= load(options).catch((error: unknown) => {
    starting = null;
    console.warn("[grove] could not start Sentry", error);
  });
  return starting;
}

async function load({ dsn, app, version, environment }: Options): Promise<void> {
  const Sentry = await import("./sentryBrowser");
  // Sentry listens for itself from here on.
  window.removeEventListener("error", onEarlyError);
  window.removeEventListener("unhandledrejection", onEarlyRejection);
  Sentry.init({
    dsn,
    release: `${app}@${version ?? "dev"}`,
    environment,
    // Left unset, these are all collected: the reader's IP address among
    // them, and query strings, which can hold a sign-in code.
    dataCollection: { userInfo: false, cookies: false, httpBodies: [], urlQueryParams: false },
    tracesSampleRate: TRACES_SAMPLE_RATE,
    // One event per page load, named after its page. Streamed spans are all
    // named "pageload", which says nothing about which page was slow.
    traceLifecycle: "static",
    // urlQueryParams above covers everything but this.
    beforeSendTransaction: (event) => {
      if (event.request?.url !== undefined) event.request.url = event.request.url.split(/[?#]/)[0];
      return event;
    },
    // No trace headers on the app's own requests: nothing reads them.
    tracePropagationTargets: [],
    // Buffer mode: the last minute of the session is kept in memory and
    // sent only when an error happens or someone reports a bug. The plan has
    // 50 replays a month for every app together, and recording every session
    // would burn through that in a day of build season.
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 1.0,
    integrations: [
      Sentry.browserTracingIntegration({
        beforeStartSpan: (span) => ({ ...span, name: pageName(span.name) }),
        // The page load's span ends with the last thing inside it, and
        // Sentry's own files arrive five seconds in: counted, they would
        // make every page load look that slow.
        ignoreResourceSpans: ["resource.script", "resource.css", "resource.link", "resource.img", "resource.other"],
      }),
      Sentry.replayIntegration({
        // Text is left readable because a replay of an internal team tool
        // with every word blanked out shows nothing worth watching. Inputs
        // stay masked: they are where passwords, and anything else someone
        // would not want replayed, get typed.
        maskAllText: false,
        maskAllInputs: true,
        blockAllMedia: false,
        // A write refused in tutorial mode is the sandbox doing its job.
        beforeErrorSampling: (event) =>
          event.exception?.values?.some(({ type }) => type === TUTORIAL_ERROR) !== true,
      }),
    ],
  });
  Sentry.setTag("app", app);
  sentry = Sentry;
  applyUser();
  for (const { error, type } of earlyErrors) {
    Sentry.captureException(error, { mechanism: { handled: false, type: `grove.early.${type}` } });
  }
  earlyErrors = [];
}

// The name of the sandbox's TutorialModeError (sentry.test.tsx holds them
// together). Importing it would pull the sandbox into this file.
const TUTORIAL_ERROR = "TutorialModeError";

// One name for every event, team or person's page: "/chime/events/:id". A
// Convex id always holds a digit, and so does a team or match number.
export function pageName(path: string): string {
  return path
    .split("/")
    .map((part) => (/\d/.test(part) ? ":id" : part))
    .join("/");
}

// The Grove user id and role, and nothing that names the person. Most of
// the team are minors, and their names and emails stay out of a third
// party; the Slack thread that carries the report names the reporter.
export function setGroveSentryUser(user: { id: string; role?: string } | null): void {
  pendingUser = user;
  applyUser();
}

function applyUser(): void {
  if (sentry === null) return;
  sentry.setUser(pendingUser === null ? null : { id: pendingUser.id });
  sentry.setTag("role", pendingUser?.role);
}

// Send the report to Sentry too, with the replay of what led up to it.
// Returns the event id to store beside the Grove's copy, or undefined when
// Sentry is not running here.
//
// Bugs only. Sentry sends the replay with every feedback event, whatever
// `includeReplay` says, and ideas were using up more than half of the
// month's replays. The Grove has an idea's text, screenshot and context
// already, and nobody watches a replay of one.
export async function captureGroveFeedback({
  message,
  app,
  kind,
  url,
  screenshot,
  contextJson,
}: {
  message: string;
  app: string;
  kind: "bug" | "idea";
  url: string;
  screenshot?: Uint8Array;
  contextJson: string;
}): Promise<string | undefined> {
  if (kind === "idea") return undefined;
  // A report sent in the first seconds does not wait for the page to settle.
  await start();
  if (sentry === null) return undefined;
  // captureFeedback only uploads a buffered replay itself when the source
  // is "api"; with our own source it would attach the id of a replay that
  // was never sent. Flushing first sends the buffer and keeps recording,
  // so the feedback event below links to a replay that exists.
  await sentry.getReplay()?.flush();
  return sentry.captureFeedback(
    { message, source: "grove-report", tags: { app, kind }, url },
    {
      includeReplay: true,
      attachments: [
        ...(screenshot === undefined
          ? []
          : [{ filename: "screenshot.png", data: screenshot, contentType: "image/png" }]),
        { filename: "context.json", data: contextJson, contentType: "application/json" },
      ],
    },
  );
}
