// What searchIndex.js and tutorialCatalog.js share. Both are also imported by
// the browser, so this file imports nothing.
//
// Plain JavaScript on purpose: Node loads this file directly from
// node_modules, and refuses to strip types from anything under there.

export function text(value, name, max) {
  if (typeof value !== "string") return { problem: `${name} is required and must be a string` };
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > max) {
    return { problem: `${name} must be 1–${max} characters once trimmed` };
  }
  return { value: trimmed };
}

/** A Vite plugin that writes `body` to `fileName` beside index.html. */
export function jsonAssetPlugin({ name, fileName, body }) {
  let base = "/";

  return {
    name,
    configResolved(config) {
      base = config.base.endsWith("/") ? config.base : `${config.base}/`;
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName, source: body });
    },
    // So a local Grove can read it from a running app.
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if ((req.url ?? "").split("?")[0] !== `${base}${fileName}`) return next();
        res.setHeader("Content-Type", "application/json");
        res.end(body);
      });
    },
  };
}
