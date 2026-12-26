import { useMutation, useQuery } from "convex/react";
import type { FunctionReference } from "convex/server";
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { useMe } from "./guards";
import { useGrove } from "./provider";
import { GroveTour, type TourStep } from "./GroveTour";
import { useTutorialSlot } from "./tutorialSlot";
import {
  autoOpening,
  unseenChanges,
  type ChangelogEntry,
  type TutorialSlide,
} from "./tutorialState";

// The first-run tutorial every Grove app shows, and the "What's new" note
// that replaces it for everyone who has seen it before. The mechanism is
// shared; the slides and the changelog are the app's. Put it inside
// GroveShell and its menu gains an item that reopens the tutorial:
//
//   <GroveShell nav={nav}>
//     <Outlet />
//     <GroveTutorial
//       version={TUTORIAL_VERSION}
//       slides={slides}
//       changelog={changelog}
//       seenVersion={api.tutorial.seenVersion}
//       markSeen={api.tutorial.markSeen}
//     />
//   </GroveShell>
//
// It belongs behind RequireSignedIn: both wrapped functions derive the
// caller from the Grove's token and refuse anyone who isn't active.

export type GroveTutorialProps = {
  // The app's major version. Bumping it shows newcomers the tutorial and
  // everyone else the changelog entries they have not seen.
  version: number;
  slides?: TutorialSlide[];
  // What changed in each major version. Someone coming back after a bump
  // gets the entries since the version they last dismissed instead of the
  // whole tutorial again. A bump with no entry opens nothing.
  //
  // Few visits read it, so an app with a long one gives a function that
  // imports it, and it is downloaded only for someone it is shown to:
  //   changelog={async () => (await import("@/changelog")).changelog}
  changelog?: ChangelogEntry[] | (() => Promise<ChangelogEntry[]>);
  // The app's thin wrappers over the SDK's tutorial helpers.
  seenVersion: FunctionReference<"query", "public", Record<string, never>, number | null>;
  markSeen: FunctionReference<"mutation", "public", { version: number }, null>;
  // The line above the slide's heading.
  title?: string;
  // The guided tour (GroveTour): steps that walk through the app itself.
  // Given, it replaces the slides — on a first visit and from the menu's
  // "Take the tour". It needs the router: the current path and a navigate.
  tour?: TourStep[];
  pathname?: string;
  navigate?: (to: string) => void;
};

export function GroveTutorial({
  version,
  slides = NO_SLIDES,
  changelog: given = NO_CHANGES,
  seenVersion,
  markSeen,
  title = "How this app works",
  tour = NO_STEPS,
  pathname,
  navigate,
}: GroveTutorialProps) {
  const { changelog, loadChangelog, changelogFailed } = useChangelog(given);
  const me = useMe();
  const { appName, app } = useGrove();
  // While a hands-on tutorial runs (../tutorials), the first-run tour keeps
  // out of its way: it would open on top of it, move to its own pages, and
  // its "seen" write would be refused by the sandbox. It opens afterwards.
  const sandbox = app?.sandbox;
  const practising = useSyncExternalStore(
    useCallback((onChange: () => void) => sandbox?.subscribe(onChange) ?? (() => {}), [sandbox]),
    () => sandbox?.active ?? false,
    () => false,
  );
  const seen = useQuery(seenVersion, {});
  const record = useMutation(markSeen);
  const slot = useTutorialSlot();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const [open, setOpen] = useState(false);
  // "changelog" is the note that opens itself after a bump, holding only
  // what this person missed; "history" is every version, opened from the
  // menu's "What's new".
  const [mode, setMode] = useState<"tutorial" | "changelog" | "history">("tutorial");
  const [step, setStep] = useState(0);
  // Held rather than derived: dismissing records the version, the
  // seen-version query re-resolves, and a derived list would empty itself
  // while the dialog was still on screen.
  const [entries, setEntries] = useState<ChangelogEntry[]>([]);
  // Auto-open is once per page load. Without this, closing the tutorial and
  // then having the seen-version query re-resolve would open it again.
  const offered = useRef(false);

  const hasTour = tour.length > 0;
  const [touring, setTouring] = useState(false);
  const show = useCallback(() => {
    if (hasTour) {
      setOpen(false);
      setTouring(true);
      return;
    }
    setMode("tutorial");
    setStep(0);
    setOpen(true);
  }, [hasTour]);

  // Which versions to mark New in the history: the ones after what this
  // person had dismissed when the page loaded. The first answer, not the
  // current one — closing the note after a bump records this version, and
  // reading it then would mark nothing new.
  const seenOnArrival = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    if (seenOnArrival.current === undefined && seen !== undefined) seenOnArrival.current = seen;
  }, [seen]);
  const [newAfter, setNewAfter] = useState<number | null>(null);
  const showHistory = useCallback(() => {
    setNewAfter(typeof seenOnArrival.current === "number" ? seenOnArrival.current : null);
    setMode("history");
    setOpen(true);
    loadChangelog();
  }, [loadChangelog]);

  // Record first, then close. Hanging the recording solely off the dialog's
  // `close` event looked tidier and did not work: closing through React left
  // the event unfired, so skipping never persisted and the tutorial came
  // back on the next load. Every explicit exit calls this directly, and the
  // close listener below still calls it for Escape, which bypasses React
  // entirely. Recording twice is harmless — recordTutorialView is a no-op
  // when the row already exists.
  const dismiss = useCallback(() => {
    void record({ version });
    setOpen(false);
  }, [record, version]);
  const finishTour = useCallback(() => {
    void record({ version });
    setTouring(false);
  }, [record, version]);

  // A link straight into a hands-on tutorial (?tutorial=…, from the Grove's
  // Tutorials page) is what this visit is for: the first-run tour would open
  // on top of it. Read once, before GroveTutorials strips the parameter.
  const [linkedToTutorial] = useState(
    () => typeof window !== "undefined" && new URLSearchParams(window.location.search).has("tutorial"),
  );
  useEffect(() => {
    if (practising) setTouring(false);
  }, [practising]);
  useEffect(() => {
    if (offered.current || linkedToTutorial || practising) return;
    // Behind on versions, so there may be something to show.
    if (changelog === null && typeof seen === "number" && seen < version) loadChangelog();
    const opening = autoOpening({
      seenVersion: seen,
      version,
      status: me?.status,
      slideCount: slides.length + tour.length,
      changelog: changelog ?? NO_CHANGES,
    });
    if (opening === null) return;
    offered.current = true;
    if (opening === "tutorial") {
      show();
      return;
    }
    setEntries(unseenChanges(changelog ?? NO_CHANGES, seen ?? 0, version));
    setMode("changelog");
    setOpen(true);
  }, [seen, version, me?.status, slides.length, tour.length, changelog, loadChangelog, show, linkedToTutorial, practising]);

  // Lend the header a way back in, but only while there is something to
  // show. Registering null on unmount takes the button away with it.
  const introduces = slides.length > 0 || hasTour;
  useEffect(() => {
    if (!introduces) return;
    slot.register(show, hasTour ? "Take the tour" : undefined);
    return () => slot.register(null);
  }, [slot, show, introduces, hasTour]);

  // Likewise the menu's "What's new", while there is a changelog to show.
  const hasChangelog = changelog === null || changelog.length > 0;
  useEffect(() => {
    if (!hasChangelog) return;
    slot.registerChangelog(showHistory);
    return () => slot.registerChangelog(null);
  }, [slot, showHistory, hasChangelog]);

  // showModal() is what makes this a real dialog rather than a div on top
  // of the page: focus moves in, the rest of the document leaves the tab
  // order, Escape closes it, and focus returns to whatever opened it. None
  // of that is worth hand-rolling.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  // Escape closes the dialog natively, around React; record that too.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    const onClose = () => {
      dismiss();
    };
    dialog.addEventListener("close", onClose);
    return () => dialog.removeEventListener("close", onClose);
  }, [dismiss]);

  if (!introduces && !hasChangelog) return null;
  const history = mode === "history";
  const showingChanges = mode === "changelog" || history;
  const slide = slides[Math.min(step, slides.length - 1)];
  const last = step === slides.length - 1;

  return (
    <>
    {touring && (
      <GroveTour steps={tour} appName={appName} pathname={pathname} navigate={navigate} onFinish={finishTour} />
    )}
    <dialog
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={headingId}
      // w-[calc(100vw-2rem)] rather than a fixed width: the phone case is
      // the one that breaks, and the UA's own max-width is not enough. The
      // whole history is a sheet from the bottom on a phone, where a long
      // list belongs under the thumb.
      className={
        history
          ? "m-auto w-[calc(100vw-2rem)] max-w-lg rounded-xl border bg-card p-0 text-card-foreground shadow-lg backdrop:bg-black/50 max-sm:mb-0 max-sm:w-full max-sm:max-w-none max-sm:rounded-b-none max-sm:border-x-0 max-sm:border-b-0"
          : "m-auto w-[calc(100vw-2rem)] max-w-md rounded-xl border bg-card p-0 text-card-foreground shadow-lg backdrop:bg-black/50"
      }
    >
      {/* One fixed height for every slide, capped to the viewport. Sizing to
        the content instead let a short slide draw a short dialog and a long
        one a tall dialog, so Next and Back jumped to a new place on the
        screen at every step and people missed them. The body scrolls inside
        this box; the header and footer do not move. */}
      <div
        className={
          history
            ? "flex h-[min(40rem,calc(100svh-2rem))] flex-col max-sm:h-[calc(100svh-4.5rem)] max-sm:pb-[env(safe-area-inset-bottom)]"
            : "flex h-[min(32rem,calc(100svh-2rem))] flex-col"
        }
      >
        <div className="flex items-start justify-between gap-3 border-b px-5 py-4">
          <div className="min-w-0">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {history
                ? `${appName} · every version`
                : showingChanges
                ? `${appName} · ${majorLabel(version)}`
                : `${title} · step ${step + 1} of ${slides.length}`}
            </p>
            <h2 id={headingId} className="mt-1 text-2xl font-semibold tracking-tight">
              {showingChanges ? "What's new" : slide?.title}
            </h2>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={dismiss}
            className="-mr-1 shrink-0 rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <svg viewBox="0 0 20 20" className="size-4" aria-hidden="true">
              <path
                d="M5 5l10 10M15 5L5 15"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                fill="none"
              />
            </svg>
          </button>
        </div>

        {showingChanges ? (
          <>
            {changelog === null ? (
              <p role="status" className="flex-1 px-5 py-5 text-sm text-muted-foreground">
                {changelogFailed ? "This didn't load. Reload the page and try again." : "Loading…"}
              </p>
            ) : history ? (
              <ChangesBody entries={allChanges(changelog, version)} newAfter={newAfter} />
            ) : (
              <ChangesBody
                entries={entries}
                more={
                  allChanges(changelog, version).length > entries.length ? showHistory : undefined
                }
              />
            )}
            <div className="flex items-center justify-between gap-3 border-t px-5 py-3">
              {/* The way back to the whole walkthrough for anyone who wants
                it, without making everyone sit through it. */}
              {introduces ? (
                <button
                  type="button"
                  onClick={show}
                  className="min-w-0 truncate text-sm text-muted-foreground hover:text-foreground"
                >
                  {hasTour ? "Take the tour" : "See the tutorial"}
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                onClick={dismiss}
                className="min-w-20 shrink-0 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90"
              >
                Got it
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="flex-1 overflow-y-auto px-5 py-5">
              {/* Centred while the slide is short, scrolled once it is not. */}
              <div className="grid min-h-full content-center gap-4">
                {slide?.icon !== undefined && (
                  <div className="flex items-center justify-center rounded-lg bg-muted py-6 text-muted-foreground">
                    {slide?.icon}
                  </div>
                )}
                <div className="text-sm leading-relaxed text-muted-foreground">{slide?.body}</div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 border-t px-5 py-3">
              <button
                type="button"
                onClick={dismiss}
                className="shrink-0 text-sm text-muted-foreground hover:text-foreground"
              >
                Skip
              </button>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  disabled={step === 0}
                  onClick={() => setStep((current) => current - 1)}
                  className="rounded-md border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-40 disabled:hover:bg-transparent"
                >
                  Back
                </button>
                <button
                  type="button"
                  onClick={() => (last ? dismiss() : setStep((current) => current + 1))}
                  // min-w keeps Done exactly as wide as Next, so the last step
                  // does not nudge the button sideways under a waiting thumb.
                  className="min-w-20 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90"
                >
                  {last ? "Done" : "Next"}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </dialog>
    </>
  );
}

// The changelog as given, or fetched on `loadChangelog` where the app gave a
// function: null until it is here. A failed fetch is tried again the next
// time it is asked for.
function useChangelog(given: ChangelogEntry[] | (() => Promise<ChangelogEntry[]>)) {
  const [loaded, setLoaded] = useState<ChangelogEntry[] | null>(null);
  const [changelogFailed, setFailed] = useState(false);
  const loading = useRef(false);
  const source = useRef(given);
  useEffect(() => {
    source.current = given;
  }, [given]);
  const loadChangelog = useCallback(() => {
    const load = source.current;
    if (typeof load !== "function" || loading.current) return;
    loading.current = true;
    setFailed(false);
    load().then(setLoaded, () => {
      loading.current = false;
      setFailed(true);
    });
  }, []);
  return { changelog: typeof given === "function" ? loaded : given, loadChangelog, changelogFailed };
}

const NO_STEPS: TourStep[] = [];
const NO_SLIDES: TutorialSlide[] = [];
const NO_CHANGES: ChangelogEntry[] = [];

// The same two-digit major the header's Vxx.yy badge leads with, so the
// number here is one people can match against what they see.
function majorLabel(version: number): string {
  return `V${String(Math.max(0, Math.trunc(version))).padStart(2, "0")}`;
}

// Every entry the build has reached, newest first. One written ahead of
// the bump that ships it stays hidden, as it does in the note.
function allChanges(changelog: readonly ChangelogEntry[], version: number): ChangelogEntry[] {
  return unseenChanges(changelog, Number.NEGATIVE_INFINITY, version);
}

function ChangesBody({
  entries,
  newAfter = null,
  more,
}: {
  entries: ChangelogEntry[];
  // Versions after this one are marked New. Null marks nothing.
  newAfter?: number | null;
  // The note shows only what was missed; this opens the rest.
  more?: () => void;
}) {
  // A version label on each section only earns its place when there is
  // more than one to tell apart, or a headline to hang it on.
  const labelled = entries.length > 1 || entries.some((entry) => entry.title !== undefined);
  return (
    <div className="flex-1 overflow-y-auto px-5 py-5">
      <div className="grid gap-5">
        {entries.map((entry) => (
          <section key={entry.version} className="grid gap-2">
            {labelled && (
              <h3 className="text-sm font-semibold text-foreground">
                {majorLabel(entry.version)}
                {entry.title !== undefined && ` · ${entry.title}`}
                {newAfter !== null && entry.version > newAfter && (
                  <span className="ml-2 rounded-full bg-primary/10 px-1.5 py-px align-middle text-[0.6875rem] font-medium text-primary">
                    New
                  </span>
                )}
              </h3>
            )}
            <ul className="grid list-disc gap-2 pl-5 text-sm leading-relaxed text-muted-foreground marker:text-muted-foreground/60">
              {entry.changes.map((change, index) => (
                <li key={index}>{change}</li>
              ))}
            </ul>
          </section>
        ))}
        {more !== undefined && (
          <button
            type="button"
            onClick={more}
            className="justify-self-start text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            See every version
          </button>
        )}
      </div>
    </div>
  );
}
