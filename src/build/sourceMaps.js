// Sends a production build's source maps to Sentry, so an error there names
// the file and line it came from instead of a column in a minified script.
//
// Used from vite.config.ts, after every other plugin:
//
//   import { groveSourceMaps } from "@frc1678/grove-sdk/build"
//
//   export default defineConfig({
//     plugins: [react(), tailwindcss(), groveSourceMaps()],
//   })
//
// It does its work only where SENTRY_AUTH_TOKEN is set, which is the deploy
// job and nowhere else: a local build and CI's are left exactly as they were.
// SENTRY_ORG and SENTRY_PROJECT say where the maps go.
//
// Two promises, whatever Sentry does:
//
//   - a map is never published. It holds the app's source, and the site is
//     public. Sentry's plugin moves the maps out of the bundle before it is
//     written, and dropMaps below removes any it left;
//   - a deploy never fails, because of a bad token or because Sentry is down.
//     It says so in the log, and that build's errors stay hard to read.
//
// Plain JavaScript on purpose: Node loads this file directly from
// node_modules, and refuses to strip types from anything under there.

function warn(error) {
  const reason = error instanceof Error ? error.message : String(error);
  // The first form is what puts a line on a GitHub Actions run's summary.
  console.warn(`::warning::[grove] source maps did not reach Sentry: ${reason.split("\n")[0]}`);
}

export function dropMaps() {
  return {
    name: "grove-drop-source-maps",
    enforce: "post",
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        for (const name of Object.keys(bundle)) if (name.endsWith(".map")) delete bundle[name];
      },
    },
  };
}

export async function groveSourceMaps() {
  if (!process.env.SENTRY_AUTH_TOKEN) return [];
  try {
    // Loaded only here: it brings a command line tool with it.
    const { sentryVitePlugin } = await import("@sentry/bundler-plugins/vite");
    return [
      ...sentryVitePlugin({
        telemetry: false,
        errorHandler: warn,
        // The SDK names the release when it starts Sentry (report/sentry.ts),
        // and a map is matched to its script by an id written into both.
        release: { inject: false, create: false, finalize: false, setCommits: false, deploy: false },
        injectModuleVersions: false,
      }),
      dropMaps(),
    ];
  } catch (error) {
    warn(error);
    return [];
  }
}
