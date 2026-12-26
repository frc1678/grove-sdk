import type { Plugin, UserConfig } from "vite";

export type AppShellOptions = {
  /**
   * Paths under the app's base that are not pages of the app and must
   * always go to the network: a static page in public/ ("packing/"), an
   * HTTP route the browser is sent to ("oauth/"). "api/" is always excepted.
   */
  except?: string[];
};

export declare const WORKER_FILE: string;
export declare const SHELL_BACKGROUND: { light: string; dark: string };
/** The service worker's source, with `except` written in. */
export declare function appShellWorker(options?: AppShellOptions): string;
export declare function appShellBackgroundCss(): string;
export declare const SHELL_ASSET_REL: string;
/** `<link>`s naming the build's scripts and stylesheets the page does not already name. */
export declare function shellAssetLinks(fileNames: string[], html: string, base: string): string;
/** Build config that keeps the first screen's libraries in a chunk of their own; {} for an app that splits its own. */
export declare function vendorChunk(config: UserConfig): UserConfig;
/** Emits sw.js into production builds and has GroveProvider register it. */
export declare function groveAppShell(options?: AppShellOptions): Plugin;
