import type { Sandbox } from "../sandbox";

// Which files are being sent right now, so that no tutorial starts meanwhile.
//
// A tutorial ends by loading the page again, which cuts off a file still being
// sent. And what an app saves once the file has arrived would count as
// practice, and never be saved. Waiting before a tutorial starts avoids both.

// Uploads often run in plain functions, so this is one list for the page and
// not something from a React context.
const sending = new Set<object>();
const listeners = new Set<() => void>();
// The sandboxes of the tutorials on this page.
const sandboxes = new Set<Sandbox>();

// An upload that never says it is over must not keep tutorials away for good.
export const LONGEST_MS = 30 * 60_000;

function changed() {
  for (const listener of [...listeners]) listener();
}

/**
 * Lets no tutorial start until the function it gives back is called:
 *
 *   const done = startSendingFile();
 *
 * Call it once the file has arrived and the save that points to it is
 * answered, and also when either fails or is cancelled. Calling it twice does
 * no harm, any number of files can be on their way at once, and each lets go
 * by itself after 30 minutes. During a tutorial it holds nothing back: that
 * file is practice.
 */
export function startSendingFile(): () => void {
  if ([...sandboxes].some((sandbox) => sandbox.active)) return () => {};
  const file = {};
  const done = () => {
    clearTimeout(limit);
    if (sending.delete(file)) changed();
  };
  const limit = setTimeout(done, LONGEST_MS);
  sending.add(file);
  changed();
  return done;
}

/**
 * The same around a promise, which is over when it succeeds or fails:
 *
 *   await whileSendingFile(async () => {
 *     const id = await upload(file);
 *     await savePhoto({ id });
 *   });
 */
export async function whileSendingFile<T>(send: () => Promise<T>): Promise<T> {
  const done = startSendingFile();
  try {
    return await send();
  } finally {
    done();
  }
}

export const isSendingFile = () => sending.size > 0;

export function onSendingFile(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

// What is sent while this one is open is practice.
export const practisesIn = (sandbox: Sandbox) => void sandboxes.add(sandbox);

/** @internal For tests. */
export function resetSendingFilesForTests(): void {
  sending.clear();
  sandboxes.clear();
  changed();
}
