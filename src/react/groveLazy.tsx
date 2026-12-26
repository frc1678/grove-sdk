import { useCallback, useEffect, useState, type ComponentType, type ReactNode } from "react";
import {
  CHUNK_OFFLINE_RETRY_MS,
  ChunkLoadError,
  hasTypedText,
  loadChunk,
  untilOnline,
  type ChunkTrouble,
} from "./loadChunk";
import { hasUnsavedWarning } from "./unloadPrompt";

export type GroveLazyOptions = {
  /** For a screen nobody stands at: it recovers by itself (see loadChunk). */
  unattended?: boolean;
  /** What stands in the part's place while it loads. */
  fallback?: ReactNode;
};

export type GroveLazy<Props extends object> = ComponentType<Props> & {
  /** Starts the download early, for example when a link to the page is touched. */
  preload: () => void;
};

/**
 * A component in a file of its own:
 *
 *   const Metrics = groveLazy(async () => (await import("@/routes/metrics")).Metrics);
 *   { path: "metrics", Component: Metrics }
 *
 * Used instead of React.lazy or the router's `lazy`, which both keep a
 * failed import for good, so that nothing short of a reload could retry.
 * It needs no Suspense, and it says what is wrong in the part's own place
 * when the file does not come (ChunkError).
 */
export function groveLazy<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
  { unattended = false, fallback = <Loading /> }: GroveLazyOptions = {},
): GroveLazy<Props> {
  let Ready: ComponentType<Props> | undefined;
  let coming: Promise<void> | undefined;
  const fetchPart = () => {
    coming ??= load().then(
      (part) => {
        Ready = part;
      },
      (error: unknown) => {
        coming = undefined;
        throw error;
      },
    );
    return coming;
  };
  // loadChunk tells parts apart by the text of the function it is given.
  fetchPart.toString = () => String(load);

  function Part(props: Props) {
    const [arrived, setArrived] = useState(Ready !== undefined);
    const [trouble, setTrouble] = useState<ChunkTrouble | null>(null);
    const [broken, setBroken] = useState<{ error: unknown } | null>(null);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
      if (arrived) return;
      const leaving = new AbortController();
      const { signal } = leaving;
      void (async () => {
        for (;;) {
          try {
            await loadChunk(fetchPart, { unattended, onTrouble: setTrouble, signal });
            if (!signal.aborted) setArrived(true);
            return;
          } catch (error) {
            if (signal.aborted) return;
            if (!(error instanceof ChunkLoadError)) {
              setBroken({ error });
              return;
            }
            setTrouble(error.trouble);
            if (error.trouble !== "offline") return;
            await untilOnline(CHUNK_OFFLINE_RETRY_MS, signal);
          }
          if (signal.aborted) return;
        }
      })();
      return () => leaving.abort();
    }, [arrived, attempt]);

    const retry = useCallback(() => {
      setTrouble(null);
      setAttempt((count) => count + 1);
    }, []);

    // The part's own mistake: for the app's error boundary, as with any
    // component.
    if (broken !== null) throw broken.error;
    if (arrived && Ready !== undefined) return <Ready {...props} />;
    if (trouble !== null) return <ChunkError trouble={trouble} unattended={unattended} onRetry={retry} />;
    return fallback;
  }

  return Object.assign(Part, { preload: () => void fetchPart().catch(() => undefined) });
}

// Held back a moment, so a part already on the device does not flash it.
function Loading() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 300);
    return () => clearTimeout(timer);
  }, []);
  return (
    <p role="status" className="min-h-10 p-6 text-center text-sm text-muted-foreground">
      {shown ? "Loading…" : ""}
    </p>
  );
}

export type ChunkErrorProps = {
  trouble: ChunkTrouble;
  onRetry: () => void;
  unattended?: boolean;
};

const TITLE: Record<ChunkTrouble, string> = {
  offline: "No connection",
  updated: "This app was updated",
  stuck: "This didn't load",
};

function explain(trouble: ChunkTrouble, unattended: boolean, unsaved: boolean): string {
  if (trouble === "offline") return "It opens by itself when the connection is back.";
  if (unattended) return "It tries again by itself every minute.";
  const why = trouble === "updated" ? "Reload to get the new version." : "Try again, or reload the page.";
  return unsaved ? `${why} Reloading loses changes you have not saved.` : why;
}

/** What groveLazy shows when a part does not load. Also for an app that calls loadChunk itself. */
export function ChunkError({ trouble, onRetry, unattended = false }: ChunkErrorProps) {
  const button = "h-9 rounded-md border px-4 text-sm font-medium hover:bg-accent";
  return (
    <div role="alert" className="flex min-h-48 flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="text-lg font-semibold">{TITLE[trouble]}</p>
      <p className="max-w-md text-sm text-balance text-muted-foreground">{explain(trouble, unattended, hasTypedText() || hasUnsavedWarning())}</p>
      {!unattended && (
        <div className="flex flex-wrap justify-center gap-2">
          {trouble !== "updated" && (
            <button type="button" className={button} onClick={onRetry}>
              Retry
            </button>
          )}
          {trouble !== "offline" && (
            <button type="button" className={button} onClick={() => window.location.reload()}>
              Reload
            </button>
          )}
        </div>
      )}
    </div>
  );
}
