import { ConvexReactClient, type ConvexReactClientOptions, type Watch } from "convex/react";
import { getFunctionName, makeFunctionReference, type FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { Sandbox, type SandboxOptions } from "./sandbox";
import { UnsavedAnswers } from "./unsaved";

// How long a practised write takes to "save". Long enough that a button's
// saving state shows, as it would against the server.
const PRACTICE_DELAY_MS = 120;

// What a write the tutorial does not practise fails with. Failing, not
// resolving null: the app's own error handling then says it (a toast), and
// code that would use the result (navigate to the new id, read a field of
// it) never runs. A null result led to /items/null pages and TypeErrors.
export const NOT_SAVED_MESSAGE = "Not saved: you're in tutorial mode, so that isn't part of this practice.";
export class TutorialModeError extends Error {
  constructor() {
    super(NOT_SAVED_MESSAGE);
    this.name = "TutorialModeError";
  }
}

// What the installed Convex accepts as a function. From 1.46 that is either of
// two kinds of reference, and an override that takes only one no longer
// typechecks. Read from the base client, not named, because an app may still
// be on a Convex that has only the one.
type QueryRef = Parameters<ConvexReactClient["watchQuery"]>[0];
type MutationRef = Parameters<ConvexReactClient["mutation"]>[0];
type ActionRef = Parameters<ConvexReactClient["action"]>[0];

// The Convex client every Grove app talks to its own deployment through,
// with the tutorial sandbox (sandbox.ts) on the only two doors a write can
// leave by. While the sandbox is closed this is ConvexReactClient exactly:
// every method below falls straight through to it.
//
// useQuery, useMutation and useAction all go through `watchQuery`,
// `mutation` and `action` on the client in context, so wrapping those three
// covers every hook in every app with no change to the app.
export class SandboxConvexClient extends ConvexReactClient {
  readonly sandbox: Sandbox;
  /** @internal Which answers show a change still being saved (./unsaved.ts). */
  readonly unsaved = new UnsavedAnswers();
  // What the page is watching, by function name then by arguments, so an
  // effect can read a query without knowing its arguments (box.readAll).
  private readonly watched = new Map<string, Map<string, { args: Record<string, unknown>; count: number }>>();

  constructor(address: string, options?: ConvexReactClientOptions, sandbox?: SandboxOptions) {
    super(address, options);
    this.sandbox = new Sandbox(sandbox);
    // Mutations only: an action, once sent, goes on without the page.
    this.sandbox.saving = () => this.connectionState().inflightMutations > 0;
    this.sandbox.watching = (name) => [...(this.watched.get(name)?.values() ?? [])].map((entry) => entry.args);
    // box.read: the result the client already holds for a query the page is
    // watching. Reading does not subscribe, so an unwatched query is
    // undefined rather than fetched.
    this.sandbox.reader = (name, args) => {
      try {
        return (super.watchQuery as (...all: unknown[]) => Watch<unknown>)(
          makeFunctionReference<"query">(name),
          args,
        ).localQueryResult();
      } catch {
        return undefined;
      }
    };
  }

  override watchQuery<Query extends QueryRef>(
    query: Query,
    ...argsAndOptions: any[]
  ): Watch<FunctionReturnType<Query>> {
    const base = (super.watchQuery as (...all: unknown[]) => Watch<FunctionReturnType<Query>>)(
      query,
      ...argsAndOptions,
    );
    const sandbox = this.sandbox;
    const name = getFunctionName(query);
    const args: unknown = argsAndOptions[0] ?? {};
    // The view is worked out again only when the server's result or the
    // layer changed. React compares what a watch returns by identity, and an
    // edit builds a new array every time it runs: without this, a page
    // would re-render for ever.
    let memo: { base: unknown; version: number; local: boolean; view: unknown } | null = null;
    return {
      ...base,
      onUpdate: (callback: () => void) => {
        const offWatched = this.track(name, args as Record<string, unknown>);
        const offLayer = sandbox.subscribe(callback);
        // A query about a practice document is never sent. The server
        // would refuse the id, and the refusal would reach the page as an
        // error.
        const offServer = sandbox.isLocal(args) ? () => {} : base.onUpdate(callback);
        return () => {
          offWatched();
          offLayer();
          offServer();
        };
      },
      localQueryResult: () => {
        const local = sandbox.isLocal(args);
        const server = local ? undefined : base.localQueryResult();
        if (
          memo !== null &&
          memo.base === server &&
          memo.version === sandbox.version &&
          memo.local === local
        ) {
          return memo.view as FunctionReturnType<Query>;
        }
        const view = sandbox.view(name, args, () => server);
        memo = { base: server, version: sandbox.version, local, view };
        return view as FunctionReturnType<Query>;
      },
    };
  }

  private track(name: string, args: Record<string, unknown>): () => void {
    const key = JSON.stringify(args);
    const byArgs = this.watched.get(name) ?? new Map();
    this.watched.set(name, byArgs);
    const entry = byArgs.get(key) ?? { args, count: 0 };
    entry.count += 1;
    byArgs.set(key, entry);
    return () => {
      entry.count -= 1;
      if (entry.count <= 0) byArgs.delete(key);
    };
  }

  override mutation<Mutation extends MutationRef>(
    mutation: Mutation,
    ...argsAndOptions: any[]
  ): Promise<FunctionReturnType<Mutation>> {
    const practised = this.practise("mutation", mutation, argsAndOptions[0]);
    if (practised !== null) return practised as Promise<FunctionReturnType<Mutation>>;
    const send = super.mutation as (...all: unknown[]) => Promise<FunctionReturnType<Mutation>>;
    const [args, options] = argsAndOptions;
    const name = getFunctionName(mutation);
    if (options?.optimisticUpdate === undefined) return this.noteRefusal(name, send.call(this, mutation, ...argsAndOptions));
    const { update, settled } = this.unsaved.track(options.optimisticUpdate);
    // One promise all the way, for the reason at noteRefusal.
    const sent = send.call(this, mutation, args, { ...options, optimisticUpdate: update }).then(
      (value) => {
        settled();
        return value;
      },
      (error: unknown) => {
        settled();
        throw error;
      },
    );
    return this.noteRefusal(name, sent);
  }

  // Handed on through this one promise, never listened to on the side: a
  // second branch would mark the first as handled, and a refused save the app
  // ignores would no longer reach Sentry or a problem report, which listen for
  // unhandled rejections (../report/errorBuffer.ts).
  private noteRefusal<T>(name: string, sent: Promise<T>): Promise<T> {
    if (!this.sandbox.isRealChange(name)) return sent;
    return sent.catch((error: unknown) => {
      if (this.sandbox.active) this.sandbox.refused = true;
      throw error;
    });
  }

  override action<Action extends ActionRef>(
    action: Action,
    ...args: any[]
  ): Promise<FunctionReturnType<Action>> {
    const practised = this.practise("action", action, args[0]);
    if (practised !== null) return practised as Promise<FunctionReturnType<Action>>;
    return (super.action as (...all: unknown[]) => Promise<FunctionReturnType<Action>>)(
      action,
      ...args,
    );
  }

  // The write's practice result, or null when it should be sent as usual.
  private practise(
    kind: "mutation" | "action",
    fn: MutationRef | ActionRef,
    args: unknown,
  ): Promise<unknown> | null {
    if (!this.sandbox.active) return null;
    const result = this.sandbox.write(kind, getFunctionName(fn), args ?? {});
    if (!result.handled) return null;
    const refusal = this.sandbox.lastWriteRefusal;
    if (refusal !== null) {
      return new Promise((_, reject) => setTimeout(() => reject(new ConvexError(refusal.message)), PRACTICE_DELAY_MS));
    }
    if (this.sandbox.lastWriteBlocked) {
      return new Promise((_, reject) => setTimeout(() => reject(new TutorialModeError()), PRACTICE_DELAY_MS));
    }
    return new Promise((resolve) => setTimeout(() => resolve(result.value), PRACTICE_DELAY_MS));
  }
}
