import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { TutorialRole } from "../build/tutorialCatalog";
import { functionName, PRACTICE_PREFIX, type Sandbox } from "../sandbox";
import { appSaysUnsaved } from "../react/unloadPrompt";
import { leaveUnmounted, pageAnswers, pageIsKept, pause, reloadPage, Typed, untilSaved } from "./leave";
import { isSendingFile, onSendingFile, practisesIn } from "./sendingFile";
import {
  findTarget,
  routePath,
  tutorialsFor,
  untilMet,
  type Tutorial,
  type TutorialStep,
} from "./types";

// Tutorial mode: the list of an app's tutorials, and the thing that runs
// one. Unlike the tour (GroveTour), nothing is dimmed and nothing is
// blocked: the page stays live, the person does the task themselves, and
// the sandbox keeps every change in the browser. What is on screen while a
// tutorial runs:
//
//  - an amber frame round the whole page and a strip across the top saying
//    this is practice and nothing is saved, with the way out;
//  - a ring on the control the current step is about;
//  - a small card with the step, out of the way of what it points at.
//
// GroveTutorials (GroveTutorials.tsx) is this wired to a Grove app. The
// Grove itself, which has its own provider tree, renders this directly.

export type TutorialRunnerProps = {
  // The app's sandbox: client.sandbox on a SandboxConvexClient.
  sandbox: Sandbox;
  appName: string;
  tutorials: readonly Tutorial[];
  // The signed-in person's effective role. Tutorials above it are not shown.
  role: TutorialRole | undefined;
  // The signed-in person, handed to effects as `box.me`.
  me?: { name?: string; userId?: string };
  // Ids of the tutorials this person has finished. Undefined while unknown.
  completed: ReadonlySet<string> | undefined;
  // Called once each time someone reaches the end of a tutorial.
  // Return a promise of whether the Grove recorded it, and the done card says
  // "+N points" only once it has; return nothing and it is taken as recorded.
  onComplete: (tutorial: Tutorial) => void | Promise<boolean>;
  // The router's current path and its navigate.
  pathname: string;
  navigate: (to: string) => void;
  // The Grove's Tutorials page, linked from the list.
  allHref?: string;
  // Hands the menu a way to open the list, and "2/5" to show beside it.
  register?: (open: (() => void) | null, badge?: string) => void;
  // How the page is loaded again when a tutorial ends. For tests.
  reload?: () => void;
};

type Run = {
  tutorial: Tutorial;
  index: number;
  // intro: the "nothing is saved" card. steps: the task. done: finished,
  // still practising. free: finished and carrying on without the card.
  phase: "intro" | "steps" | "done" | "free";
  // Whether finishing earned the points, or they were already earned.
  first: boolean;
  // Whether the Grove has the completion: still sending, yes, or not.
  recorded: "sending" | "yes" | "no";
};

type Box = { top: number; left: number; width: number; height: number };

// The height of the strip across the top, which the page moves down by.
const STRIP = 28;
const PAD = 5;
// How long a finished step shows its tick before the next one opens.
const TICK_MS = 650;
// A blocked write only earns a notice if the person just did something:
// apps also write on timers (presence, autosave), and those are not news.
const GESTURE_MS = 2500;
// How long a ?tutorial=<id> link waits for the app to offer that tutorial.
const LINK_WAIT_MS = 4000;
// The least time a step is on screen before a condition that already
// holds moves it on. A tap or a write moves it on at once.
const READ_MS = 1500;
// A typed value counts once the field has lost focus, or has not changed
// for this long: not at the first keystroke, mid-word.
const SETTLE_MS = 1200;
// With no connection, how often to look whether the page can be loaded again.
const RETRY_MS = 3000;

const MODE_CLASS = "grove-tutorial-mode";
const STYLE_ID = "grove-tutorial-style";
// The page moves down by the strip, and the shell's header sticks below it
// (GroveShell reads --grove-tutorial-top).
// useCellGrid's message would sit at the bottom, under the card, so it goes to
// the top meanwhile, unless the card is up there.
const CARD_TOP_CLASS = "grove-tutorial-card-top";
const MODE_CSS = `html.${MODE_CLASS}{--grove-tutorial-top:${STRIP}px}html.${MODE_CLASS} body{padding-top:${STRIP}px}html.${MODE_CLASS}:not(.${CARD_TOP_CLASS}) .grove-grid-toast{top:${STRIP + 8}px;bottom:auto}`;

function points(count: number): string {
  return `${count} point${count === 1 ? "" : "s"}`;
}

export function TutorialRunner({
  sandbox,
  appName,
  tutorials,
  role,
  me,
  completed,
  onComplete,
  pathname,
  navigate,
  allHref,
  register,
  reload = reloadPage,
}: TutorialRunnerProps) {
  const offered = useMemo(() => tutorialsFor(tutorials, role), [tutorials, role]);
  const [listOpen, setListOpen] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [ticked, setTicked] = useState(false);
  const [notice, setNotice] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [cardHeight, setCardHeight] = useState(200);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const layerRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDialogElement>(null);
  const listHeading = useId();
  const elementRef = useRef<HTMLElement | null>(null);
  const lastGesture = useRef(0);
  // stuck: asked to leave, but the page cannot be loaded again yet. kept: the
  // device has the page, so it can be left all the same. refused: a real
  // change was not saved. A new page would take the app's message with it, so
  // the card says so, and the person says when to go.
  const [leaving, setLeaving] = useState<"no" | "going" | "stuck" | "kept" | "refused">("no");
  const canLeave = leaving === "no" || leaving === "refused";
  // Counts attempts to leave, so that starting another tutorial, or the
  // runner going away, calls off the one under way.
  const attempt = useRef(0);
  // Finished tutorials whose points the Grove has not answered for yet.
  const recording = useRef(0);
  const closing = useRef<number | undefined>(undefined);
  const typed = useMemo(() => new Typed(), []);
  useEffect(() => typed.listen(), [typed]);
  // Read by effects that must not restart when the page or the app's
  // navigate changes: an app hands a new navigate on every render.
  const here = useRef({ pathname, navigate, completed, onComplete, me });
  here.current = { pathname, navigate, completed, onComplete, me };
  const runRef = useRef(run);
  runRef.current = run;

  const step: TutorialStep | undefined =
    run !== null && run.phase === "steps" ? run.tutorial.steps[run.index] : undefined;
  const doneCount = offered.filter((tutorial) => completed?.has(tutorial.id) === true).length;

  // ——— Opening the list ———

  const [typedLeft, setTypedLeft] = useState(false);
  const openList = useCallback(() => {
    // Not during a tutorial: what is typed then is practice.
    setTypedLeft(runRef.current === null && typed.left());
    setListOpen(true);
  }, [typed]);
  useEffect(() => {
    if (!listOpen || runRef.current !== null) return;
    let closed = false;
    void appSaysUnsaved().then((unsaved) => {
      if (unsaved && !closed) setTypedLeft(true);
    });
    return () => {
      closed = true;
    };
  }, [listOpen]);
  const hasTutorials = offered.length > 0;
  const badge = completed === undefined ? undefined : `${doneCount}/${offered.length}`;
  useEffect(() => {
    if (register === undefined || !hasTutorials) return;
    register(openList, badge);
    return () => register(null);
  }, [register, openList, hasTutorials, badge]);

  useEffect(() => {
    const dialog = listRef.current;
    if (dialog === null) return;
    if (listOpen && !dialog.open) dialog.showModal();
    if (!listOpen && dialog.open) dialog.close();
  }, [listOpen]);

  // ——— Starting and leaving ———

  const sendingFile = useSyncExternalStore(onSendingFile, isSendingFile, () => false);
  // Every way in comes through here: the list, a link, the next tutorial.
  const start = useCallback(
    (tutorial: Tutorial) => {
      if (isSendingFile()) {
        // The list says what it waits for, and can start it afterwards.
        setListOpen(true);
        return;
      }
      setListOpen(false);
      setTicked(false);
      setNotice(false);
      setHidden(false);
      setLeaving("no");
      attempt.current += 1;
      setRun({ tutorial, index: 0, phase: "intro", first: false, recorded: "sending" });
    },
    [],
  );

  // The sandbox is open exactly while a tutorial is running, and that is
  // decided here and nowhere else. The amber frame is drawn from `run`, so
  // if anything else could close the sandbox the frame would promise
  // "nothing is saved" over a page that saves. (React's StrictMode found
  // this: it runs every effect's cleanup once on mount, which closed a
  // sandbox that a ?tutorial= link had just opened.) The intro card stands
  // between starting and the first step, so the sandbox is open before
  // anyone can act.
  //
  // Nothing closes it again but a new page (leave.ts).
  const runningTutorial = run?.tutorial;
  useEffect(() => {
    if (runningTutorial === undefined) return;
    window.clearTimeout(closing.current);
    // Straight from one tutorial into the next.
    sandbox.exit();
    practisesIn(sandbox);
    sandbox.enter({
      effects: runningTutorial.effects,
      allow: runningTutorial.allow,
      setup: runningTutorial.setup,
      me: here.current.me,
    });
    return () => {
      // Another tutorial, or StrictMode's second run, calls this off at once.
      closing.current = window.setTimeout(() => {
        attempt.current += 1;
        void leaveUnmounted(sandbox, reload);
      }, 0);
    };
  }, [sandbox, runningTutorial, reload]);

  const exit = useCallback(async () => {
    const mine = ++attempt.current;
    const off = () => attempt.current !== mine;
    setLeaving("going");
    // A page showing a practice document has nothing left to show.
    // (Only then: a tutorial that made a practice document but stayed on
    // the list has no reason to be moved.)
    const onPractice = () =>
      decodeURIComponent(window.location.pathname + window.location.search).includes(PRACTICE_PREFIX);
    if (sandbox.madePracticeDocs && onPractice()) {
      here.current.navigate(runRef.current?.tutorial.steps.find((item) => item.route !== undefined)?.route ?? "/");
      await untilSaved(onPractice);
    }
    for (;;) {
      // Points on their way, and real saves from before the tutorial.
      const saved = await untilSaved(() => !off() && (recording.current > 0 || sandbox.saving()));
      if (!off() && sandbox.refused) {
        sandbox.refused = false;
        setLeaving("refused");
        setHidden(false);
        return;
      }
      const answers = saved && !off() && (await pageAnswers());
      if (off()) return;
      if (answers) {
        reload();
        // Still here: the way out must work again.
        await pause(RETRY_MS);
        if (!off()) setLeaving("no");
        return;
      }
      const kept = saved && (await pageIsKept());
      if (off()) return;
      setLeaving(kept ? "kept" : "stuck");
      setHidden(false);
      await pause(RETRY_MS);
      if (off()) return;
    }
  }, [sandbox, reload]);

  const finish = useCallback((current: Run) => {
    const first = here.current.completed?.has(current.tutorial.id) !== true;
    const sent = here.current.onComplete(current.tutorial);
    setRun({ ...current, phase: "done", first, recorded: sent === undefined ? "yes" : "sending" });
    if (sent === undefined) return;
    recording.current += 1;
    const answered = () => void (recording.current -= 1);
    void sent.then(answered, answered);
    void sent.then(
      (ok) => setRun((now) => (now?.tutorial.id === current.tutorial.id ? { ...now, recorded: ok ? "yes" : "no" } : now)),
      () => setRun((now) => (now?.tutorial.id === current.tutorial.id ? { ...now, recorded: "no" } : now)),
    );
  }, []);

  // The page (path and query) each step was on when the person moved past
  // it, so Back can return there: a later step may have gone elsewhere.
  const stepPages = useRef(new Map<number, string>());
  const goingBack = useRef(false);
  const advance = useCallback(() => {
    setTicked(false);
    const current = runRef.current;
    if (current === null || current.phase !== "steps") return;
    stepPages.current.set(current.index, `${here.current.pathname}${window.location.search}`);
    if (current.index < current.tutorial.steps.length - 1) {
      setRun({ ...current, index: current.index + 1 });
    } else {
      finish(current);
    }
  }, [finish]);

  const back = useCallback(() => {
    setTicked(false);
    goingBack.current = true;
    setRun((current) =>
      current === null || current.phase !== "steps" || current.index === 0
        ? current
        : { ...current, index: current.index - 1 },
    );
  }, []);

  // A link from the Grove's Tutorials page: /<slug>/?tutorial=<id> starts
  // that one, and ?tutorial alone opens the list.
  const linked = useRef(false);
  // An app may hand over a longer list a moment later, once it knows what
  // this person may do. So a link to a tutorial that is not offered yet
  // waits for it, and only settles for the list after LINK_WAIT_MS.
  const [linkWaited, setLinkWaited] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setLinkWaited(true), LINK_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (linked.current) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has("tutorial")) return;
    const id = url.searchParams.get("tutorial");
    const wanted = offered.find((tutorial) => tutorial.id === id);
    if (wanted === undefined && !linkWaited && id !== "") return;
    if (wanted === undefined && offered.length === 0) return;
    linked.current = true;
    url.searchParams.delete("tutorial");
    window.history.replaceState(window.history.state, "", url);
    // And through the router, which keeps its own copy of the location: a
    // page that writes search params would otherwise put ?tutorial back,
    // and an app that remembers a view would remember it.
    here.current.navigate(`${here.current.pathname}${url.search}${url.hash}`);
    if (wanted !== undefined) start(wanted);
    else setListOpen(true);
  }, [offered, start, linkWaited]);

  // ——— The frame ———

  const running = run !== null;
  useEffect(() => {
    if (!running) return;
    if (document.getElementById(STYLE_ID) === null) {
      const style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = MODE_CSS;
      document.head.appendChild(style);
    }
    document.documentElement.classList.add(MODE_CLASS);
    return () => document.documentElement.classList.remove(MODE_CLASS);
  }, [running]);

  // The layer goes in the browser's top layer, so a dialog the app opens
  // never covers the card.
  useEffect(() => {
    const layer = layerRef.current;
    if (!running || layer === null || typeof layer.showPopover !== "function") return;
    try {
      layer.showPopover();
    } catch {
      // Already showing.
    }
  }, [running]);

  useEffect(() => {
    if (!running) return;
    const onGesture = () => {
      lastGesture.current = Date.now();
    };
    window.addEventListener("pointerdown", onGesture, true);
    window.addEventListener("keydown", onGesture, true);
    return () => {
      window.removeEventListener("pointerdown", onGesture, true);
      window.removeEventListener("keydown", onGesture, true);
    };
  }, [running]);

  // ——— The current step ———

  const measure = useCallback(() => {
    setViewport({ width: document.documentElement.clientWidth, height: window.innerHeight });
    const element = elementRef.current;
    if (element === null || !element.isConnected) {
      setBox(null);
      return;
    }
    const rect = element.getBoundingClientRect();
    const left = Math.max(rect.left, PAD);
    const top = Math.max(rect.top, STRIP + PAD);
    const right = Math.min(rect.right, document.documentElement.clientWidth - PAD);
    const bottom = Math.min(rect.bottom, window.innerHeight - PAD);
    const next =
      right > left && bottom > top ? { top, left, width: right - left, height: bottom - top } : null;
    setBox((current) =>
      current !== null &&
      next !== null &&
      current.top === next.top &&
      current.left === next.left &&
      current.width === next.width &&
      current.height === next.height
        ? current
        : next,
    );
  }, []);

  // Open the step's page, then keep looking for what it points at: the
  // target is often inside a dialog the person has yet to open. The same
  // tick checks whether they have done what the step waits for.
  useEffect(() => {
    if (step === undefined) {
      elementRef.current = null;
      setBox(null);
      return;
    }
    elementRef.current = null;
    setBox(null);
    const { navigate: go } = here.current;
    // A route with a query ("/queue?lane=grade") is a different view of the
    // same page, so it counts as elsewhere until the query matches too.
    const onRoute = () => {
      if (step.route === undefined) return true;
      const path = here.current.pathname;
      return step.route.includes("?")
        ? step.route === `${path}${window.location.search}`
        : routePath(step.route) === path;
    };
    if (!onRoute()) go(step.route as string);
    else if (goingBack.current && step.route === undefined) {
      const left = stepPages.current.get(runRef.current?.index ?? -1);
      if (left !== undefined && left !== `${here.current.pathname}${window.location.search}`) go(left);
    }
    goingBack.current = false;
    // Nothing is checked until the step's own page has loaded: the page the
    // person was on could already satisfy a condition meant for after it.
    let arrived = onRoute();
    const opened = Date.now();
    // For `value`: what the field held when the step opened (a prefilled
    // name is not the person's), and when it last changed.
    let startValue: string | undefined;
    let lastValue: string | undefined;
    let changedAt = opened;
    let met = false;
    let scrolled = false;
    // Content that loads after the first scroll can push the target off
    // screen. Bring it back, until the person scrolls on their own.
    let personScrolled = false;
    const onPersonScroll = () => {
      personScrolled = true;
    };
    window.addEventListener("wheel", onPersonScroll, { passive: true });
    window.addEventListener("touchmove", onPersonScroll, { passive: true });
    window.addEventListener("keydown", onPersonScroll);
    let topLayer = 0;
    const pass = () => {
      if (met) return;
      met = true;
      setTicked(true);
      window.setTimeout(advance, TICK_MS);
    };
    const look = () => {
      const found = findTarget(document, step.target);
      if (found !== elementRef.current) {
        elementRef.current = found;
        if (found !== null && !scrolled) {
          scrolled = true;
          found.scrollIntoView({ block: "center", inline: "nearest" });
        }
      } else if (found !== null && !personScrolled) {
        const rect = found.getBoundingClientRect();
        if (rect.bottom < 0 || rect.top > window.innerHeight) {
          found.scrollIntoView({ block: "center", inline: "nearest" });
        }
      }
      measure();
      // A dialog opened with showModal() joins the top layer above this
      // one. Showing the layer again puts it back on top.
      const modals = document.querySelectorAll("dialog[open]").length;
      const layer = layerRef.current;
      if (modals !== topLayer && layer !== null && typeof layer.showPopover === "function") {
        topLayer = modals;
        try {
          layer.hidePopover();
          layer.showPopover();
        } catch {
          // Not showing yet; the effect above shows it.
        }
      }
      const until = step.until;
      if (until !== undefined && !("did" in until) && !("click" in until)) {
        // A state that already holds when the step opens (a dialog still up
        // from the last one) would move on before anyone read the step.
        if (!arrived) arrived = onRoute();
        let settled = true;
        if ("value" in until) {
          const fields = [...document.querySelectorAll<HTMLInputElement>(until.value)];
          const now = fields.map((field) => field.value ?? field.textContent ?? "").join("\u0000");
          if (startValue === undefined && arrived) startValue = now;
          if (now !== lastValue) {
            lastValue = now;
            changedAt = Date.now();
          }
          const typing = fields.some((field) => field === document.activeElement);
          settled = now !== startValue && (!typing || Date.now() - changedAt >= SETTLE_MS);
        }
        if (arrived && settled && Date.now() - opened >= READ_MS && untilMet(until, here.current.pathname, document)) pass();
      }
    };
    // Not on the first tick for a state the page may already be in from the
    // step before: give the page a beat to settle.
    const timer = window.setInterval(look, 250);
    const first = window.setTimeout(look, 60);

    const until = step.until;
    const offEvent =
      until !== undefined && "did" in until
        ? sandbox.onEvent((event) => {
            if (event.name !== functionName(until.did)) return;
            // A write the effect refused, as the server would, did not happen.
            if (event.kind === "refused") return;
            if (until.when !== undefined && !until.when(event.args)) return;
            pass();
          })
        : () => {};
    const onClick = (event: MouseEvent) => {
      if (until === undefined || !("click" in until)) return;
      const target = event.target;
      if (target instanceof Element && target.closest(until.click) !== null) pass();
    };
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("wheel", onPersonScroll);
      window.removeEventListener("touchmove", onPersonScroll);
      window.removeEventListener("keydown", onPersonScroll);
      window.clearInterval(timer);
      window.clearTimeout(first);
      offEvent();
      document.removeEventListener("click", onClick, true);
    };
  }, [step, sandbox, advance, measure]);

  useEffect(() => {
    if (!running) return;
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    measure();
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [running, measure]);

  // A write the tutorial does not practise was dropped. Say so, briefly.
  useEffect(() => {
    if (!running) return;
    let timer = 0;
    const off = sandbox.onEvent((event) => {
      if (event.kind !== "blocked") return;
      if (Date.now() - lastGesture.current > GESTURE_MS) return;
      setNotice(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setNotice(false), 5000);
    });
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, [running, sandbox]);

  useLayoutEffect(() => {
    const height = cardRef.current?.getBoundingClientRect().height;
    if (height !== undefined && height > 0) setCardHeight(height);
  }, [run, box, notice, ticked, hidden, leaving]);

  // ——— Drawing ———

  const next = offered.find(
    (tutorial) => tutorial.id !== run?.tutorial.id && completed?.has(tutorial.id) !== true,
  );

  // The card sits at the bottom, on the right from a tablet up, and moves
  // out of the way when the thing it points at is underneath it.
  const phone = viewport.width > 0 && viewport.width < 640;
  const cardWidth = phone ? viewport.width - 16 : 368;
  const cardTop = viewport.height - cardHeight - 12;
  const under = box !== null && box.top + box.height > cardTop - 8;
  const cardOnTop = running && phone && under && !hidden;
  useLayoutEffect(() => {
    document.documentElement.classList.toggle(CARD_TOP_CLASS, cardOnTop);
    return () => document.documentElement.classList.remove(CARD_TOP_CLASS);
  }, [cardOnTop]);
  let cardStyle: React.CSSProperties;
  if (phone) {
    cardStyle = under
      ? { left: 8, top: STRIP + 8, width: cardWidth }
      : { left: 8, bottom: 8, width: cardWidth };
  } else {
    const onRight = box !== null && box.left + box.width > viewport.width - cardWidth - 24;
    cardStyle =
      under && onRight
        ? { left: 12, bottom: 12, width: cardWidth }
        : { right: 12, bottom: 12, width: cardWidth };
  }

  return (
    <>
      {run !== null && (
        <div
          ref={layerRef}
          popover="manual"
          // aria-live for the step changing under a screen reader, and so a
          // dialog library that hides everything outside its dialog leaves
          // this alone: they all spare live regions.
          aria-live="polite"
          className="pointer-events-none fixed inset-0 z-[2147483000] m-0 h-full max-h-none w-full max-w-none overflow-visible border-0 bg-transparent p-0 text-foreground"
        >
          {/* The frame: this is practice. */}
          <div
            aria-hidden="true"
            className="fixed inset-0 border-[3px] border-amber-500"
            style={{ boxShadow: "inset 0 0 48px rgba(245, 158, 11, 0.22)" }}
          />
          <div
            className="pointer-events-auto fixed inset-x-0 top-0 flex items-center gap-2 bg-amber-500 px-3 text-xs font-medium text-black"
            style={{ height: STRIP }}
          >
            <span className="min-w-0 flex-1 truncate">
              <span className="font-semibold uppercase tracking-wide">Tutorial mode</span>
              <span>{leaving === "going" ? " · leaving…" : " · nothing is saved"}</span>
            </span>
            <button
              type="button"
              onClick={() => void exit()}
              disabled={!canLeave}
              className="shrink-0 rounded px-2 py-0.5 font-semibold underline-offset-2 hover:bg-black/10 hover:underline"
            >
              Exit tutorial
            </button>
          </div>

          {box !== null && step !== undefined && (
            <div
              aria-hidden="true"
              className="pointer-events-none fixed rounded-lg ring-[3px] ring-amber-500 transition-all duration-150"
              style={{
                top: box.top - PAD,
                left: box.left - PAD,
                width: box.width + PAD * 2,
                height: box.height + PAD * 2,
                boxShadow: "0 0 0 6px rgba(245, 158, 11, 0.25)",
              }}
            />
          )}

          {hidden ? (
            <button
              type="button"
              onClick={() => setHidden(false)}
              className="pointer-events-auto fixed right-3 bottom-3 rounded-full border border-amber-500 bg-popover px-3 py-1.5 text-sm font-medium text-popover-foreground shadow-lg"
            >
              Show the step
            </button>
          ) : (
            <div
              ref={cardRef}
              role="group"
              aria-label={`${appName} tutorial: ${run.tutorial.title}`}
              style={cardStyle}
              className="pointer-events-auto fixed flex max-h-[min(24rem,55svh)] flex-col rounded-xl border border-amber-500/60 bg-popover text-popover-foreground shadow-2xl"
            >
              <div className="flex items-center gap-2 px-4 pt-3 text-xs text-muted-foreground">
                <span className="min-w-0 flex-1 truncate">
                  {run.phase === "steps"
                    ? `${run.tutorial.title} · step ${run.index + 1} of ${run.tutorial.steps.length}`
                    : run.tutorial.title}
                </span>
                <button
                  type="button"
                  onClick={() => setHidden(true)}
                  className="shrink-0 rounded px-1 hover:text-foreground"
                >
                  Hide
                </button>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-1.5 pb-3">
                {run.phase === "intro" && (
                  <>
                    <h2 className="text-base font-semibold leading-snug">You're in tutorial mode</h2>
                    <div className="mt-1 grid gap-2 text-sm leading-relaxed text-muted-foreground">
                      <p>
                        This is the real {appName}, with the real data on screen. While the amber
                        frame is up, <strong className="text-foreground">nothing you do is saved</strong>
                        : your changes show on this screen only, nobody else sees them, and they
                        are gone when you leave.
                      </p>
                      <p>So go ahead and change things. You can't break anything here.</p>
                    </div>
                  </>
                )}
                {step !== undefined && (
                  <>
                    <h2 className="flex items-start gap-2 text-base font-semibold leading-snug">
                      <span className="min-w-0 flex-1">{step.title}</span>
                      {ticked && (
                        <span className="shrink-0 rounded-full bg-emerald-600 px-2 py-0.5 text-xs font-medium text-white">
                          Done
                        </span>
                      )}
                    </h2>
                    <div className="mt-1 text-sm leading-relaxed text-muted-foreground">{step.body}</div>
                  </>
                )}
                {run.phase === "done" && (
                  <>
                    <h2 className="text-base font-semibold leading-snug">Tutorial complete</h2>
                    <div className="mt-1 grid gap-2 text-sm leading-relaxed text-muted-foreground">
                      <p>
                        {run.recorded === "no" ? (
                          <>
                            Done, but your points could not be recorded just now. Run it again
                            later to collect them.
                          </>
                        ) : run.recorded === "sending" ? (
                          <>Recording your points…</>
                        ) : run.first ? (
                          <>
                            <strong className="text-foreground">
                              +{points(run.tutorial.points)}
                            </strong>{" "}
                            for finishing “{run.tutorial.title}”.
                          </>
                        ) : (
                          <>You already have the {points(run.tutorial.points)} for this one.</>
                        )}
                      </p>
                      <p>
                        You're still in tutorial mode. Keep trying things if you like: none of it
                        is saved.
                      </p>
                    </div>
                  </>
                )}
                {run.phase === "free" && (
                  <p className="text-sm leading-relaxed text-muted-foreground">
                    Still in tutorial mode. Try anything: nothing is saved. Exit when you're done.
                  </p>
                )}
                {(leaving === "stuck" || leaving === "kept") && (
                  <div role="status" className="mt-2 rounded-md bg-amber-500/15 px-2 py-1.5 text-xs leading-relaxed text-foreground">
                    <p>
                      No connection, so the tutorial can't end yet. Still nothing you do is saved. It
                      ends by itself once you're back online.
                    </p>
                    {leaving === "kept" && (
                      <p className="mt-1">
                        <button type="button" onClick={reload} className="font-semibold underline underline-offset-2">
                          Leave now
                        </button>
                        : pages may stay empty until then.
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Below the part that scrolls, so a long step can't hide these. */}
              {leaving === "refused" && (
                <div role="status" className="mx-4 mb-2 shrink-0 rounded-md bg-amber-500/15 px-2 py-1.5 text-xs leading-relaxed text-foreground">
                  <p>
                    A change you made before the tutorial was not saved. If you still want it, make it
                    again after you leave.
                  </p>
                  <p className="mt-1">
                    <button type="button" onClick={() => void exit()} className="font-semibold underline underline-offset-2">
                      Leave now
                    </button>
                  </p>
                </div>
              )}
              {notice && (
                <p className="mx-4 mb-2 shrink-0 rounded-md bg-amber-500/15 px-2 py-1.5 text-xs leading-relaxed text-foreground">
                  That isn't part of this tutorial, so it was skipped. Nothing was saved.
                </p>
              )}

              <div className="flex items-center gap-2 border-t px-4 py-2.5">
                {run.phase === "intro" && (
                  <button
                    type="button"
                    onClick={() => setRun({ ...run, phase: "steps" })}
                    className="ml-auto min-w-20 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90"
                  >
                    Start
                  </button>
                )}
                {step !== undefined && (
                  <>
                    <div className="flex min-w-0 flex-1 items-center gap-1" aria-hidden="true">
                      {run.tutorial.steps.map((_, dot) => (
                        <span
                          key={dot}
                          className={`h-1.5 rounded-full ${dot === run.index ? "w-4 bg-amber-500" : dot < run.index ? "w-1.5 bg-amber-500/60" : "w-1.5 bg-foreground/20"}`}
                        />
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={back}
                      disabled={run.index === 0}
                      className="rounded-md border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-40"
                    >
                      Back
                    </button>
                    {step.until === undefined ? (
                      <button
                        type="button"
                        onClick={advance}
                        className="min-w-20 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90"
                      >
                        {run.index === run.tutorial.steps.length - 1 ? "Finish" : "Next"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={advance}
                        disabled={ticked}
                        className="rounded-md border px-3 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
                      >
                        Skip this step
                      </button>
                    )}
                  </>
                )}
                {run.phase === "done" && (
                  <>
                    <button
                      type="button"
                      onClick={() => setRun({ ...run, phase: "free" })}
                      className="rounded-md border px-3 py-1.5 text-sm hover:bg-accent"
                    >
                      Keep practicing
                    </button>
                    {next !== undefined ? (
                      <button
                        type="button"
                        onClick={() => start(next)}
                        className="ml-auto min-w-0 truncate rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90"
                      >
                        Next: {next.title}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void exit()}
                        disabled={!canLeave}
                        className="ml-auto min-w-20 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90"
                      >
                        Done
                      </button>
                    )}
                  </>
                )}
                {run.phase === "free" && (
                  <button
                    type="button"
                    onClick={() => void exit()}
                    disabled={!canLeave}
                    className="ml-auto rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90"
                  >
                    Exit tutorial
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      <dialog
        ref={listRef}
        aria-labelledby={listHeading}
        onClose={() => setListOpen(false)}
        className="m-auto w-[calc(100vw-2rem)] max-w-lg rounded-xl border bg-card p-0 text-card-foreground shadow-lg backdrop:bg-black/50 max-sm:mb-0 max-sm:w-full max-sm:max-w-none max-sm:rounded-b-none max-sm:border-x-0 max-sm:border-b-0"
      >
        {listOpen && (
        <div className="flex max-h-[min(40rem,calc(100svh-2rem))] flex-col max-sm:max-h-[calc(100svh-4.5rem)] max-sm:pb-[env(safe-area-inset-bottom)]">
          <div className="flex items-start justify-between gap-3 border-b px-5 py-4">
            <div className="min-w-0">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {appName}
                {completed !== undefined && ` · ${doneCount} of ${offered.length} done`}
              </p>
              <h2 id={listHeading} className="mt-1 text-2xl font-semibold tracking-tight">
                Tutorials
              </h2>
            </div>
            <button
              type="button"
              aria-label="Close"
              onClick={() => setListOpen(false)}
              className="-mr-1 shrink-0 rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <svg viewBox="0 0 20 20" className="size-4" aria-hidden="true">
                <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" />
              </svg>
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <p className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm leading-relaxed">
              Each one is a short task you do yourself, in the real app. While a tutorial is
              running <strong>nothing you change is saved</strong> and nobody else sees it, so try
              things freely.
            </p>
            {typedLeft && (
              <p className="mt-2 rounded-lg border px-3 py-2 text-sm leading-relaxed">
                <strong>Save your changes on this page first.</strong> The page loads again when a
                tutorial ends, and anything not saved is lost.
              </p>
            )}
            {sendingFile && (
              <p role="status" className="mt-2 rounded-lg border px-3 py-2 text-sm leading-relaxed">
                <strong>Wait for your upload to finish.</strong> Then you can start a tutorial.
              </p>
            )}
            <ul className="mt-3 grid gap-2">
              {offered.map((tutorial) => {
                const done = completed?.has(tutorial.id) === true;
                return (
                  <li key={tutorial.id} className="flex items-center gap-3 rounded-lg border px-3 py-2.5">
                    <span
                      aria-hidden="true"
                      className={`flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${done ? "bg-emerald-600 text-white" : "border text-muted-foreground"}`}
                    >
                      {done ? "✓" : ""}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium leading-snug">{tutorial.title}</p>
                      <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                        {tutorial.summary}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {tutorial.minutes !== undefined && `About ${tutorial.minutes} min · `}
                        {points(tutorial.points)}
                        {done && " · done"}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => start(tutorial)}
                      disabled={sendingFile}
                      className={
                        done
                          ? "shrink-0 rounded-md border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-40"
                          : "shrink-0 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40"
                      }
                    >
                      {done ? "Again" : "Start"}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
          {allHref !== undefined && (
            <div className="border-t px-5 py-3">
              <a href={allHref} className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
                Every app's tutorials, and your points
              </a>
            </div>
          )}
        </div>
        )}
      </dialog>
    </>
  );
}
