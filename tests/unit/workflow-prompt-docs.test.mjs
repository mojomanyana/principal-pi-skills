/**
 * README.md lists the workflow prompts and AGENTS.md counts them, both by hand: no script
 * generates or checks either. Adding prompts/principal-deeper.md meant editing both, and the
 * next prompt will too. These tests compare the two documents with the files in prompts/,
 * which is exactly what package.json ships (`prompts/*.md`).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const read = (rel) => readFileSync(resolve(root, rel), "utf8").replace(/\r\n/g, "\n");
const shipped = readdirSync(resolve(root, "prompts"))
  .filter((file) => file.endsWith(".md"))
  .map((file) => file.slice(0, -".md".length))
  .sort();

// Breaks if a prompt file is added to or removed from prompts/ without the matching
// "- `/name <arg>` — ..." line in the README's "Workflow Prompts" list.
test("README lists every shipped workflow prompt, and only those", () => {
  const section = read("README.md").split("### Workflow Prompts\n")[1]?.split(/\n---\n|\n#{1,6} /)[0];
  assert.ok(section, 'README.md must keep its "### Workflow Prompts" section');
  const listed = [...section.matchAll(/^- `\/([a-z-]+)[ `]/gm)].map((match) => match[1]).sort();
  assert.deepEqual(listed, shipped);
});

// Breaks if prompts/ gains or loses a file while the "N workflow prompts" line in AGENTS.md
// keeps the old count or the old list of names.
test("AGENTS.md counts and names every shipped workflow prompt", () => {
  const line = read("AGENTS.md").match(/^- \*\*(\d+) workflow prompts:\*\* `prompts\/principal-\{([a-z,-]+)\}\.md`$/m);
  assert.ok(line, 'AGENTS.md must keep the "- **N workflow prompts:** `prompts/principal-{a,b}.md`" line');
  assert.equal(Number(line[1]), shipped.length, "the stated count must equal the number of files in prompts/");
  assert.deepEqual(line[2].split(",").map((name) => `principal-${name}`).sort(), shipped);
});
