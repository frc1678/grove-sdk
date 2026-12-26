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
//   - names every script and stylesheet of the build in index.html, so the
//     worker keeps the whole build, lazy parts included;
//   - puts the libraries the first screen loads in a file of their own
//     (vendorChunk below), so a deploy does not send them out again;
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

export const SHELL_ASSET_REL = "grove-shell-asset";

// One <link> per script and stylesheet under assets/ that the page does not
// already name.
export function shellAssetLinks(fileNames, html, base) {
  return fileNames
    .filter((name) => name.startsWith("assets/") && /\.(?:js|css)$/.test(name))
    .map((name) => `${base}${name}`)
    .filter((href) => !html.includes(`"${href}"`))
    .sort()
    .map((href) => `<link rel="${SHELL_ASSET_REL}" href="${href}">`)
    .join("");
}

// A script's file name is a hash of its content, and the worker fetches every
// name it has not seen. With the libraries (React, Convex, Base UI) in the same file as the app's own code, a one-line change to
// the app renames that file and every lazy part that imports from it, and
// everyone downloads all of it after each deploy. Apart, the libraries keep
// their name until one of them is updated or the app uses more of it.
//
// "$initial" keeps this to what the first screen already loads: a library
// only a lazy page needs stays with that page. The SDK is left with the app:
// it moves far more often than the rest.
const VENDOR_GROUP = { name: "vendor", tags: ["$initial"], test: /[\\/]node_modules[\\/](?!@frc1678[\\/])/ };

// An app that splits its own chunks has already decided this.
export function vendorChunk(config) {
  const output = config.build?.rolldownOptions?.output ?? config.build?.rollupOptions?.output;
  const decided =
    Array.isArray(output) ||
    ["codeSplitting", "advancedChunks", "manualChunks", "inlineDynamicImports"].some((key) => output?.[key] !== undefined);
  return decided ? {} : { build: { rolldownOptions: { output: { codeSplitting: { groups: [VENDOR_GROUP] } } } } };
}

export function groveAppShell(options = {}) {
  let root = process.cwd();
  let building = false;
  let base = "/";
  return {
    name: "grove-app-shell",
    // After Vite has written index.html into the bundle (generateBundle).
    enforce: "post",
    config(config, { command }) {
      building = command === "build";
      // The base the worker is registered at; "" (falsy) in dev, where
      // GroveProvider registers nothing.
      base = config.base ?? "/";
      return {
        define: { __GROVE_APP_SHELL__: JSON.stringify(building ? base : "") },
        ...(building ? vendorChunk(config) : {}),
      };
    },
    configResolved(resolved) {
      root = resolved.root;
    },
    buildStart() {
      if (existsSync(join(root, "public", WORKER_FILE))) {
        throw new Error(`[grove] groveAppShell() writes ${WORKER_FILE}; delete the copy in public/.`);
      }
    },
    generateBundle(_, bundle) {
      this.emitFile({ type: "asset", fileName: WORKER_FILE, source: appShellWorker(options) });
      // Name every script and stylesheet of the build in the page, not only
      // the ones the first screen loads. The worker keeps whatever the page
      // names, so a cached page always has the whole of its own build on
      // the device: a part of the app loaded later (a lazy route, a heavy
      // library) is still there after a deploy has taken that build's files
      // off the server. A `rel` no browser knows is never fetched by the
      // page itself.
      const page = bundle["index.html"];
      if (page === undefined || page.type !== "asset") return;
      const html = String(page.source);
      const links = shellAssetLinks(Object.keys(bundle), html, base);
      if (links !== "") page.source = html.replace("</head>", `${links}</head>`);
    },
    transformIndexHtml() {
      return [{ tag: "style", children: appShellBackgroundCss(), injectTo: "head-prepend" }];
    },
  };
}
