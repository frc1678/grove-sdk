import { defineConfig } from "vitest/config";

// A guard against a hang. Vitest's 5 s default also trips when other suites are
// using the same machine, in tests nobody touched. A project without `extends`
// does not inherit the root's, so each sets it.
const testTimeout = 30_000;

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "server",
          testTimeout,
          environment: "edge-runtime",
          include: ["src/**/*.test.ts"],
          exclude: ["src/build/**/*.test.ts"],
          server: { deps: { inline: ["convex-test"] } },
        },
      },
      {
        // The build helpers run in Node, from an app's vite.config.ts: they
        // shell out to git and read files, which the edge runtime cannot.
        test: {
          name: "build",
          testTimeout,
          environment: "node",
          include: ["src/build/**/*.test.ts"],
        },
      },
      {
        // React component tests need a DOM; everything else runs on the edge
        // runtime, which is what a Convex function sees.
        test: {
          name: "react",
          testTimeout,
          environment: "jsdom",
          include: ["src/**/*.test.tsx"],
        },
      },
    ],
  },
});
