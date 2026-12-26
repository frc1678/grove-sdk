import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { build } from "vite";
import { afterAll, describe, expect, test } from "vitest";
import { appShellWorker, groveAppShell, SHELL_BACKGROUND, WORKER_FILE } from "./appShell.js";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function app(files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "grove-shell-"));
  dirs.push(root);
  writeFileSync(join(root, "index.html"), '<!doctype html><html><head></head><body><script type="module" src="/main.js"></script></body></html>');
  writeFileSync(join(root, "main.js"), "globalThis.shell = __GROVE_APP_SHELL__;");
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), body);
  }
  return root;
}

describe("groveAppShell", () => {
  test("a build holds the worker, the base for GroveProvider, and the page background", async () => {
    const root = app();
    await build({ root, base: "/chime/", logLevel: "silent", plugins: [groveAppShell()] });
    const dist = join(root, "dist");
    expect(existsSync(join(dist, WORKER_FILE))).toBe(true);
    const html = readFileSync(join(dist, "index.html"), "utf8");
    expect(html).toContain(`html { background: ${SHELL_BACKGROUND.light}; }`);
    expect(html).toContain(SHELL_BACKGROUND.dark);
    const script = /src="\/chime\/(assets\/[^"]+)"/.exec(html)?.[1];
    expect(readFileSync(join(dist, script!), "utf8")).toMatch(/shell=["'`]\/chime\/["'`]/);
  });

  test("the page names the build's lazy parts too, so the worker keeps the whole build", async () => {
    const root = app({ "lazy.js": "export const heavy = 1;" });
    writeFileSync(join(root, "main.js"), 'globalThis.shell = __GROVE_APP_SHELL__; import("./lazy.js");');
    await build({ root, base: "/chime/", logLevel: "silent", plugins: [groveAppShell()] });
    const html = readFileSync(join(root, "dist", "index.html"), "utf8");
    const lazy = /<link rel="grove-shell-asset" href="(\/chime\/assets\/lazy-[^"]+\.js)">/.exec(html)?.[1];
    expect(lazy).toBeDefined();
    expect(existsSync(join(root, "dist", lazy!.replace("/chime/", "")))).toBe(true);
    // The entry script is already named by its own tag, once.
    const entry = /src="(\/chime\/assets\/index-[^"]+\.js)"/.exec(html)![1]!;
    expect(html.split(entry).length - 1).toBe(1);
  });

  test("the dev server gets no base, so nothing is registered there", () => {
    const plugin = groveAppShell() as unknown as { config: (config: object, env: { command: string }) => { define: Record<string, string> } };
    expect(plugin.config({ base: "/chime/" }, { command: "serve" }).define.__GROVE_APP_SHELL__).toBe('""');
    expect(plugin.config({ base: "/chime/" }, { command: "build" }).define.__GROVE_APP_SHELL__).toBe('"/chime/"');
  });

  // main.js uses one library and lazy.js another; both import from main's
  // own code, the shape that renamed every file on every deploy.
  async function deploy(message: string, build_: object = {}) {
    const root = app({
      "node_modules/first/index.js": "export const first = (x) => globalThis.first(x);",
      "node_modules/later/index.js": "export const later = (x) => globalThis.later(x);",
      "node_modules/@frc1678/grove-sdk/index.js": "export const sdk = () => globalThis.sdk('sdk-code');",
      "lazy.js": 'import { later } from "later"; import { first } from "first"; later(first("lazy-code"));',
    });
    writeFileSync(
      join(root, "main.js"),
      `import { first } from "first"; import { sdk } from "@frc1678/grove-sdk/index.js"; first(sdk() + "${message}"); import("./lazy.js");`,
    );
    await build({ root, base: "/chime/", logLevel: "silent", build: build_, plugins: [groveAppShell()] });
    const assets = join(root, "dist", "assets");
    const files = Object.fromEntries(readdirSync(assets).map((name) => [name, readFileSync(join(assets, name), "utf8")]));
    return { files, names: Object.keys(files), html: readFileSync(join(root, "dist", "index.html"), "utf8") };
  }

  test("a change to the app's code leaves its libraries' file, and the lazy parts using it, under the same names", async () => {
    const before = await deploy("one");
    const after = await deploy("two");
    const renamed = after.names.filter((name) => !before.names.includes(name));
    expect(renamed).toEqual([expect.stringMatching(/^index-.*\.js$/)]);
    const vendor = after.names.find((name) => name.startsWith("vendor-"))!;
    // Only what the first screen loads, and not the SDK.
    expect(after.files[vendor]).toContain("globalThis.first");
    expect(after.files[vendor]).not.toMatch(/globalThis\.later|sdk-code/);
    // Fetched beside the entry script, not after it.
    expect(after.html).toContain(`<link rel="modulepreload" crossorigin href="/chime/assets/${vendor}">`);
  });

  test("an app that splits its own chunks keeps its split", async () => {
    const { names } = await deploy("one", {
      rolldownOptions: { output: { codeSplitting: { groups: [{ name: "mine", test: /node_modules/ }] } } },
    });
    expect(names.some((name) => name.startsWith("mine-"))).toBe(true);
    expect(names.some((name) => name.startsWith("vendor-"))).toBe(false);
  });

  test("a hand-made sw.js in public/ fails the build", async () => {
    const root = app({ "public/sw.js": "// mine" });
    await expect(build({ root, base: "/chime/", logLevel: "silent", plugins: [groveAppShell()] })).rejects.toThrow(/delete the copy/);
  });

  test("an empty except path is refused", () => {
    expect(() => appShellWorker({ except: ["/"] })).toThrow(/empty path/);
  });
});

// The worker's own routing, run against a stand-in for the browser: which
// requests it answers, from where, and what it puts in the cache.
const ORIGIN = "https://grove.test";
const PAGE = '<html><head><script type="module" src="/chime/assets/index-abc.js"></script><link rel="stylesheet" href="/chime/assets/index-abc.css"></head></html>';

function response(body: string, type: string, extra: Partial<{ ok: boolean; redirected: boolean }> = {}) {
  const make = (): any => ({
    ok: extra.ok ?? true,
    type: "basic",
    redirected: extra.redirected ?? false,
    body,
    headers: { get: (name: string) => (name === "content-type" ? type : null) },
    clone: make,
    text: async () => body,
  });
  return make();
}

function browser(source: string, site: Record<string, () => any>, existingCaches: string[] = []) {
  const stores = new Map<string, Map<string, any>>(existingCaches.map((name) => [name, new Map()]));
  const fetched: string[] = [];
  const listeners: Record<string, (event: any) => void> = {};
  const full = { on: false };
  const self = {
    registration: { scope: `${ORIGIN}/chime/` },
    location: { origin: ORIGIN },
    addEventListener: (type: string, listener: (event: any) => void) => (listeners[type] = listener),
    skipWaiting: () => undefined,
    clients: { claim: async () => undefined },
  };
  const caches = {
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name)!;
      return {
        match: async (url: string) => store.get(url),
        put: async (url: string, value: any) => {
          if (full.on) throw new Error("QuotaExceededError");
          store.set(url, value);
        },
        keys: async () => [...store.keys()].map((url) => ({ url })),
        delete: async (request: { url: string } | string) => store.delete(typeof request === "string" ? request : request.url),
      };
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
  };
  const fetch = async (input: string | { url: string }) => {
    const url = typeof input === "string" ? input : input.url;
    fetched.push(url);
    const answer = site[url];
    if (answer === undefined) throw new Error(`offline: ${url}`);
    return answer();
  };
  vm.runInNewContext(source, { self, caches, fetch, Response, URL, Set, Map, Promise, JSON, Math, RegExp });

  // What the page is handed, and separately the work that goes on behind it.
  async function begin(type: string, event: Record<string, unknown> = {}) {
    const waits: Promise<unknown>[] = [];
    let answer: Promise<any> | undefined;
    listeners[type]!({ ...event, waitUntil: (work: Promise<unknown>) => waits.push(work), respondWith: (work: Promise<any>) => (answer = work) });
    const result = answer === undefined ? undefined : await answer;
    return { result, behind: Promise.all(waits) };
  }
  async function dispatch(type: string, event: Record<string, unknown> = {}) {
    const { result, behind } = await begin(type, event);
    await behind;
    return result;
  }
  const get = (path: string, how: { mode?: string; destination?: string; method?: string; cache?: string } = {}) =>
    dispatch("fetch", {
      request: { url: `${ORIGIN}${path}`, method: how.method ?? "GET", mode: how.mode ?? "cors", destination: how.destination ?? "", cache: how.cache ?? "default" },
    });
  const page = (path: string, cache?: string) => get(path, { mode: "navigate", destination: "document", cache });
  const load = (path: string, cache = "default") =>
    begin("fetch", { request: { url: `${ORIGIN}${path}`, method: "GET", mode: "navigate", destination: "document", cache } });
  return { stores, fetched, full, load, dispatch, get, page, ask: () => dispatch("message", { data: "grove-shell:refresh" }), reload: (path: string) => page(path, "no-cache") };
}

const SITE = {
  [`${ORIGIN}/chime/`]: () => response(PAGE, "text/html"),
  [`${ORIGIN}/chime/assets/index-abc.js`]: () => response("js", "text/javascript"),
  [`${ORIGIN}/chime/assets/index-abc.css`]: () => response("css", "text/css"),
  [`${ORIGIN}/chime/favicon.svg`]: () => response("svg", "image/svg+xml"),
};
const CACHE = "grove-shell-v1:/chime/";

describe("the app shell worker", () => {
  test("install puts the page and every file it names on the device", async () => {
    const sw = browser(appShellWorker(), SITE);
    await sw.dispatch("install");
    expect([...sw.stores.get(CACHE)!.keys()].sort()).toEqual([`${ORIGIN}/chime/`, `${ORIGIN}/chime/assets/index-abc.css`, `${ORIGIN}/chime/assets/index-abc.js`]);
  });

  test("with the network gone, any page of the app and its files still load", async () => {
    const site: Record<string, () => any> = { ...SITE };
    const sw = browser(appShellWorker(), site);
    await sw.dispatch("install");
    for (const url of Object.keys(site)) delete site[url];
    expect((await sw.page("/chime/events/123")).body).toBe(PAGE);
    expect((await sw.get("/chime/assets/index-abc.js", { destination: "script" })).body).toBe("js");
  });

  test("a page is answered from the device and refreshed behind it", async () => {
    const site: Record<string, () => any> = { ...SITE };
    const sw = browser(appShellWorker(), site);
    await sw.dispatch("install");
    site[`${ORIGIN}/chime/`] = () => response(PAGE.replaceAll("abc", "def"), "text/html");
    site[`${ORIGIN}/chime/assets/index-def.js`] = () => response("js2", "text/javascript");
    site[`${ORIGIN}/chime/assets/index-def.css`] = () => response("css2", "text/css");
    expect((await sw.page("/chime/")).body).toBe(PAGE);
    await sw.ask();
    expect((await sw.page("/chime/")).body).toContain("index-def.js");
    expect(sw.stores.get(CACHE)!.has(`${ORIGIN}/chime/assets/index-def.js`)).toBe(true);
  });

  test("a reload gets the current build, and the device's copy only when the network is gone", async () => {
    const site: Record<string, () => any> = { ...SITE };
    const sw = browser(appShellWorker(), site);
    await sw.dispatch("install");
    site[`${ORIGIN}/chime/`] = () => response(PAGE.replaceAll("abc", "def"), "text/html");
    site[`${ORIGIN}/chime/assets/index-def.js`] = () => response("js2", "text/javascript");
    site[`${ORIGIN}/chime/assets/index-def.css`] = () => response("css2", "text/css");
    expect((await sw.reload("/chime/events")).body).toContain("index-def.js");
    await sw.ask();
    for (const url of Object.keys(site)) delete site[url];
    expect((await sw.reload("/chime/events")).body).toContain("index-def.js");
  });

  test.each([
    ["a launch", "default", []],
    ["a reload", "no-cache", [`${ORIGIN}/chime/`]],
  ])("%s is not made to share the connection: the build's files wait until the page asks", async (_, cache, first) => {
    const site: Record<string, () => any> = { ...SITE };
    const sw = browser(appShellWorker(), site);
    await sw.dispatch("install");
    site[`${ORIGIN}/chime/`] = () => response(PAGE.replaceAll("abc", "def"), "text/html");
    site[`${ORIGIN}/chime/assets/index-def.js`] = () => response("js2", "text/javascript");
    site[`${ORIGIN}/chime/assets/index-def.css`] = () => response("css2", "text/css");
    sw.fetched.length = 0;
    const { result, behind } = await sw.load("/chime/", cache);
    expect(result.body).toContain(cache === "default" ? "index-abc.js" : "index-def.js");
    await behind;
    expect(sw.fetched).toEqual(first);
    // The page's own request for its script, meanwhile, is not repeated.
    await sw.get("/chime/assets/index-def.js", { destination: "script" });
    await sw.ask();
    expect(sw.fetched.filter((url) => url.endsWith("index-def.js"))).toHaveLength(1);
    expect(sw.stores.get(CACHE)!.get(`${ORIGIN}/chime/`).body).toContain("index-def.js");
  });

  // Pages from before this arrangement, closed at once, or too broken to run.
  test("a page that never asks delays the next build by one more launch, not for good", async () => {
    const site: Record<string, () => any> = { ...SITE };
    const sw = browser(appShellWorker(), site);
    await sw.dispatch("install");
    site[`${ORIGIN}/chime/`] = () => response(PAGE.replaceAll("abc", "def"), "text/html");
    site[`${ORIGIN}/chime/assets/index-def.js`] = () => response("js2", "text/javascript");
    site[`${ORIGIN}/chime/assets/index-def.css`] = () => response("css2", "text/css");
    const launches = [];
    for (let n = 0; n < 3; n += 1) launches.push((await sw.page("/chime/")).body.includes("index-def.js"));
    expect(launches).toEqual([false, false, true]);
  });

  test("a new version of the worker leaves the build on the device to the page", async () => {
    const sw = browser(appShellWorker(), SITE);
    await sw.dispatch("install");
    sw.fetched.length = 0;
    await sw.dispatch("install");
    expect(sw.fetched).toEqual([]);
  });

  test("a refresh asked for by several tabs is done once", async () => {
    const sw = browser(appShellWorker(), SITE);
    await sw.dispatch("install");
    sw.fetched.length = 0;
    await Promise.all([sw.ask(), sw.ask()]);
    expect(sw.fetched).toEqual([`${ORIGIN}/chime/`]);
  });

  test("a device with no room left still gets the app's files", async () => {
    const sw = browser(appShellWorker(), SITE);
    await sw.dispatch("activate");
    sw.full.on = true;
    expect((await sw.get("/chime/assets/index-abc.js", { destination: "script" })).body).toBe("js");
  });

  test("a page that names a file the server does not have is not kept: launches stay on the whole copy", async () => {
    const site: Record<string, () => any> = { ...SITE };
    const sw = browser(appShellWorker(), site);
    await sw.dispatch("install");
    // Static hosting answers the missing script with the page itself.
    site[`${ORIGIN}/chime/`] = () => response(PAGE.replaceAll("abc", "gone"), "text/html");
    site[`${ORIGIN}/chime/assets/index-gone.js`] = () => response(PAGE, "text/html");
    site[`${ORIGIN}/chime/assets/index-gone.css`] = () => response("css", "text/css");
    await sw.page("/chime/");
    await sw.ask();
    expect(sw.stores.get(CACHE)!.has(`${ORIGIN}/chime/assets/index-gone.js`)).toBe(false);
    expect((await sw.page("/chime/")).body).toBe(PAGE);
  });

  test("files beyond the current build's are dropped oldest first, past a build's worth of spares", async () => {
    const site: Record<string, () => any> = { ...SITE };
    const sw = browser(appShellWorker(), site);
    await sw.dispatch("install");
    const store = sw.stores.get(CACHE)!;
    for (let n = 0; n < 70; n += 1) store.set(`${ORIGIN}/chime/assets/old-${n}.js`, response("old", "text/javascript"));
    await sw.ask();
    const kept = [...store.keys()].filter((url) => url.includes("/assets/old-"));
    expect(kept.length).toBe(60);
    expect(kept[0]).toContain("old-10.js");
    expect(store.has(`${ORIGIN}/chime/assets/index-abc.js`)).toBe(true);
  });

  test("the API, excepted paths, files opened as pages, writes and other apps are left to the network", async () => {
    const sw = browser(appShellWorker({ except: ["/packing/", "oauth/"] }), SITE);
    await sw.dispatch("install");
    sw.fetched.length = 0;
    expect(await sw.page("/chime/api/health")).toBeUndefined();
    expect(await sw.page("/chime/packing/")).toBeUndefined();
    expect(await sw.page("/chime/oauth/callback")).toBeUndefined();
    expect(await sw.page("/chime/manifest.webmanifest")).toBeUndefined();
    expect(await sw.page("/parts/")).toBeUndefined();
    expect(await sw.get("/chime/", { mode: "navigate", method: "POST" })).toBeUndefined();
    expect(await sw.get("/chime/grove-index.json")).toBeUndefined();
    expect(sw.fetched).toEqual([]);
  });

  test("the app's images are answered from the device once seen", async () => {
    const site: Record<string, () => any> = { ...SITE };
    const sw = browser(appShellWorker(), site);
    expect((await sw.get("/chime/favicon.svg", { destination: "image" })).body).toBe("svg");
    delete site[`${ORIGIN}/chime/favicon.svg`];
    expect((await sw.get("/chime/favicon.svg", { destination: "image" })).body).toBe("svg");
  });

  test("activate drops this app's earlier caches and leaves other apps' alone", async () => {
    const sw = browser(appShellWorker(), SITE, ["chime-shell-v1", "grove-shell-v0:/chime/", "grove-shell-v1:/parts/", CACHE, "retro-video"]);
    await sw.dispatch("activate");
    expect([...sw.stores.keys()].sort()).toEqual(["grove-shell-v1:/chime/", "grove-shell-v1:/parts/", "retro-video"]);
  });
});
