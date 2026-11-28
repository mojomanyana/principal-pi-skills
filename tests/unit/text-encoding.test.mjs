/**
 * Guard against mis-decoded punctuation in the documents users read.
 *
 * Twice a document here was saved by a tool that read its UTF-8 bytes in a legacy code page, so
 * one typographic apostrophe or dash was stored as two or three unrelated characters. README.md
 * line 18 read "Pi Daddy" + U+0393 U+00C7 U+00D6 + "s" (code page 437), and an earlier README
 * carried U+00E2 U+20AC sequences (Windows-1252). GitHub and the npm page show the stored
 * characters, so the fault is visible to every reader and to nothing in the test suite.
 *
 * The signatures below are built from code points so that this file does not contain them.
 * Tests and evaluation fixtures are not scanned: they are not shown to users.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const SKIPPED = new Set([".git", "node_modules", "tests", "evals"]);
const SIGNATURES = [
  [String.fromCharCode(0x0393, 0x00c7), "UTF-8 punctuation read as code page 437"],
  [String.fromCharCode(0x00e2, 0x20ac), "UTF-8 punctuation read as Windows-1252"],
];

/** Every Markdown document and contract template outside the skipped directories. */
function documents(dir = "") {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return SKIPPED.has(entry.name) ? [] : documents(rel);
    return /\.md(\.tmpl)?$/.test(entry.name) ? [rel] : [];
  });
}

// Breaks if a README, AGENTS.md, CHANGELOG, skill, agent, prompt, reference or contract template
// is saved with its punctuation mis-decoded through code page 437 or Windows-1252, as README.md
// line 18 was. Also breaks if the sweep stops reaching the README or the generated prompts.
test("documents shown to users contain no mis-decoded punctuation", () => {
  const files = documents();
  assert.ok(files.includes("README.md") && files.some((file) => file.startsWith("prompts/")),
    `the sweep must cover the README and the prompts, got: ${files.join(", ")}`);

  const hits = [];
  for (const file of files) {
    readFileSync(join(root, file), "utf8").split("\n").forEach((line, index) => {
      for (const [signature, cause] of SIGNATURES) {
        if (line.includes(signature)) hits.push(`${file}:${index + 1}: ${cause}`);
      }
    });
  }
  assert.deepEqual(hits, [], "replace each mis-decoded sequence with the character that was meant");
});
