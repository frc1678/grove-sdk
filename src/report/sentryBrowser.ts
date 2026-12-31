// The parts of Sentry this SDK uses, and only those.
//
// ./sentry.ts loads this file with import(). Loading "@sentry/browser" that
// way directly would hand it the whole namespace, which a bundler cannot
// trim: every app then ships all of Sentry, about twice what is used here.
export {
  browserTracingIntegration,
  captureException,
  captureFeedback,
  getReplay,
  init,
  replayIntegration,
  setTag,
  setUser,
} from "@sentry/browser";
