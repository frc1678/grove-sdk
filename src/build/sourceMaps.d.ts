import type { Plugin } from "vite";

/** Removes every source map from the bundle before it is written. */
export declare function dropMaps(): Plugin;
/** Sends the build's source maps to Sentry where SENTRY_AUTH_TOKEN is set; nothing anywhere else. */
export declare function groveSourceMaps(): Promise<Plugin[]>;
