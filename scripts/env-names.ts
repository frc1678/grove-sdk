#!/usr/bin/env bun
// Lists the deployment's environment variable NAMES with a fingerprint of
// each value, never the value itself. Pass --prod for production.
//
//   bun run env:names
//   bun run env:names --prod
import { createHash } from "node:crypto";

const args = process.argv.slice(2);
const proc = Bun.spawn(["bunx", "convex", "env", "list", ...args], {
  stdout: "pipe",
  stderr: "pipe",
});
const out = await new Response(proc.stdout).text();
const err = await new Response(proc.stderr).text();
if ((await proc.exited) !== 0) {
  // The CLI's error text never contains values.
  console.error(err.trim());
  process.exit(1);
}

// Values may span lines (multi-line JSON keys); a new variable starts only
// at a line that looks like NAME=.
const entries: { name: string; value: string }[] = [];
// The output ends with a newline; without dropping it, the empty string
// after the last one would be counted as a line break inside the final
// variable's value.
for (const line of out.replace(/\n$/, "").split("\n")) {
  const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
  if (match) {
    entries.push({ name: match[1], value: match[2] });
  } else if (entries.length > 0) {
    entries[entries.length - 1].value += `\n${line}`;
  }
}
for (const { name, value } of entries) {
  const fingerprint = createHash("sha256").update(value).digest("hex").slice(0, 8);
  // A pasted value that picked up a stray space or line break is the usual
  // reason a secret of the right length is refused; say so without showing it.
  const notes: string[] = [];
  if (/^\s/.test(value)) notes.push("leading whitespace");
  if (/\s$/.test(value)) notes.push("trailing whitespace");
  const breaks = value.split("\n").length - 1;
  if (breaks > 0) notes.push(`${breaks} line break${breaks === 1 ? "" : "s"}`);
  const note = notes.length > 0 ? `  ⚠ ${notes.join(", ")}` : "";
  console.log(`${name.padEnd(32)} sha256:${fingerprint}  ${value.length} chars${note}`);
}
