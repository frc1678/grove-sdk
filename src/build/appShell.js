import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Keeps a Grove app's own files on the device, so opening it does not wait
// on the network before anything is drawn.
//
// Used from vite.config.ts:
//
//   import { groveAppShell } from "@frc1678/grove-sdk/build"
//
//   export default defineConfig({
//     plugins: [react(), tailwindcss(), groveAppShell()],
//   })
//
// That is the whole of it for the app. A production build then:
//
//   - holds sw.js, the service worker (./appShellWorker.js says what it
//     caches and what that costs: a deploy is picked up one launch late);
//   - tells GroveProvider to register it, through the __GROVE_APP_SHELL__
//     constant, so the app's main.tsx does not change;
//   - paints the Grove theme's page background from index.html itself, so
//     a launch does not flash white on its way to a dark page.
//
// The dev server is left alone: a worker there would serve the last build
// over Vite's modules.
//
// `except` lists paths under the app's base that are not pages of the app
// and must always go to the network: a static page in public/
// ("packing/"), an HTTP route the browser is sent to ("oauth/"). "api/" is
// always excepted. Without this the worker would answer them with the
// app's own page.
//
// One worker per scope: an app that registers a service worker of its own
// at its base cannot also use this one.
//
// Plain JavaScript on purpose: Node loads this file directly from
// node_modules, and refuses to strip types from anything under there.

export const WORKER_FILE = "sw.js";

// --background in theme.css, light and dark.
export const SHELL_BACKGROUND = { light: "oklch(1 0 0)", dark: "oklch(0.145 0 0)" };

const WORKER_SOURCE = fileURLToPath(new URL("./appShellWorker.js", import.meta.url));

function normalizeExcept(except) {
  return except.map((path) => {
    const trimmed = String(path).replace(/^\/+/, "");
    if (trimmed === "") throw new Error("[grove] groveAppShell({ except }) holds an empty path, which would switch the worker off for every page.");
    return trimmed;
  });
}

export function appShellWorker(options = {}) {
  const except = normalizeExcept(options.except ?? []);
  const source = readFileSync(WORKER_SOURCE, "utf8");
  const marker = "/*__EXCEPT__*/ []";
  if (!source.includes(marker)) throw new Error("[grove] appShellWorker.js lost its except marker.");
  return source.replace(marker, JSON.stringify(except));
}

export function appShellBackgroundCss() {
  return `html { background: ${SHELL_BACKGROUND.light}; } @media (prefers-color-scheme: dark) { html { background: ${SHELL_BACKGROUND.dark}; } }`;
}

export function groveAppShell(options = {}) {
  let root = process.cwd();
  let building = false;
  return {
    name: "grove-app-shell",
    config(config, { command }) {
      building = command === "build";
      // The base the worker is registered at; "" (falsy) in dev, where
      // GroveProvider registers nothing.
      const base = config.base ?? "/";
      return { define: { __GROVE_APP_SHELL__: JSON.stringify(building ? base : "") } };
    },
    configResolved(resolved) {
      root = resolved.root;
    },
    buildStart() {
      if (existsSync(join(root, "public", WORKER_FILE))) {
        throw new Error(`[grove] groveAppShell() writes ${WORKER_FILE}; delete the copy in public/.`);
      }
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: WORKER_FILE, source: appShellWorker(options) });
    },
    transformIndexHtml() {
      return [{ tag: "style", children: appShellBackgroundCss(), injectTo: "head-prepend" }];
    },
  };
}
