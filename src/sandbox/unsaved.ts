import type { OptimisticLocalStore, OptimisticUpdate } from "convex/browser";
import { getFunctionName, type FunctionReference } from "convex/server";

// Which queries are showing a change the server has not accepted yet.
//
// A mutation's optimistic update edits the answers Convex hands to useQuery,
// and nothing on the answer says so. This notes the queries each update
// writes to, from the call until the mutation settles. Convex settles it
// only once the answers no longer need the update: refused and undone, or
// accepted and included in what the server sent.
//
// Not connectionState().hasInflightRequests, which is also true for every
// action and every mutation that touches something else: a page that always
// has one of those out would never have a saved answer.
export class UnsavedAnswers {
  private readonly pending = new Set<Set<string>>();
  private readonly listeners = new Set<() => void>();
  private readonly held = new Map<string, { key: string; value: unknown }>();

  /** Is this query's answer showing a change that is still being saved? */
  has(name: string): boolean {
    for (const names of this.pending) if (names.has(name)) return true;
    return false;
  }

  /** Called each time a mutation with an optimistic update has settled. */
  onSettled(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // The unsaved answer itself, in memory and only for as long as it is
  // unsaved: someone who leaves a page and comes back while their change is
  // still on its way should find it there, and a new visit should not.
  hold(name: string, key: string, value: unknown): void {
    this.held.set(name, { key, value });
  }
  heldFor(name: string, key: string): unknown {
    const held = this.held.get(name);
    return held?.key === key && this.has(name) ? held.value : undefined;
  }

  track<Args extends Record<string, any>>(update: OptimisticUpdate<Args>) {
    const names = new Set<string>();
    this.pending.add(names);
    return {
      // Convex runs an update again on every new answer from the server, and
      // it may write to another query then.
      update: ((store, args) =>
        update(
          {
            getQuery: (...all) => store.getQuery(...all),
            getAllQueries: (query) => store.getAllQueries(query),
            setQuery: (query: FunctionReference<"query">, queryArgs, value) => {
              names.add(getFunctionName(query));
              store.setQuery(query, queryArgs, value);
            },
          } as OptimisticLocalStore,
          args,
        )) as OptimisticUpdate<Args>,
      settled: () => {
        this.pending.delete(names);
        for (const name of names) if (!this.has(name)) this.held.delete(name);
        for (const listener of [...this.listeners]) {
          try {
            listener();
          } catch (error) {
            // The save itself went fine, or failed for its own reason: what
            // its caller gets must not change.
            console.error(error);
          }
        }
      },
    };
  }
}
