import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { groveAppShell } from "./appShell.js";
import { groveSourceMaps } from "./sourceMaps.js";

let root: string;
let server: Server;
let asked: string[];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "grove-maps-"));
  writeFileSync(join(root, "index.html"), '<!doctype html><html><head></head><body><script type="module" src="/main.js"></script></body></html>');
  writeFileSync(join(root, "main.js"), 'globalThis.later = () => import("./later.js"); console.log("entry");');
  writeFileSync(join(root, "later.js"), 'export const text = "a lazy page";');
  asked = [];
  // A Sentry that turns every request down, as it does a bad token.
  server = createServer((request, response) => {
    asked.push(request.url ?? "");
    response.writeHead(401, { "Content-Type": "application/json" }).end('{"detail":"Invalid token"}');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
  await new Promise((resolve) => server.close(resolve));
});

function files() {
  return readdirSync(join(root, "dist"), { recursive: true }).map(String);
}

async function buildApp() {
  await build({ root, logLevel: "silent", plugins: [groveAppShell(), groveSourceMaps()] });
}

describe("groveSourceMaps", () => {
  test("without a token it adds nothing to the build", async () => {
    vi.stubEnv("SENTRY_AUTH_TOKEN", "");
    expect(await groveSourceMaps()).toEqual([]);
  });

  test("a refused upload still builds, says so, and leaves no map to publish", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("SENTRY_AUTH_TOKEN", "not-a-real-token");
    vi.stubEnv("SENTRY_ORG", "example");
    vi.stubEnv("SENTRY_PROJECT", "example");
    vi.stubEnv("SENTRY_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    await buildApp();
    expect(asked.length).toBeGreaterThan(0);
    expect(warn.mock.calls.flat().join("\n")).toContain("source maps did not reach Sentry");

    const scripts = files().filter((name) => /assets.*\.js$/.test(name));
    expect(scripts.length).toBeGreaterThan(1);
    for (const name of scripts) {
      const code = readFileSync(join(root, "dist", name), "utf8");
      expect(code).toContain("_sentryDebugIds");
      expect(code).not.toContain("sourceMappingURL");
    }
    expect(files().filter((name) => name.endsWith(".map"))).toEqual([]);
  }, 60_000);
});
