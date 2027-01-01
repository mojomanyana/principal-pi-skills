import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8").replace(/\s+/g, " ");

test("design follow-ups preserve evidence and approval boundaries", () => {
  const design = read("architect/SKILL.md");
  assert.match(design, /measurement or user input is decisive, stop searching/);
  assert.match(design, /single most useful next decision/);
  assert.match(design, /Preserve the user's approval boundary/);
  const research = read("references/research.md");
  assert.match(research, /When Scout refuses more research, stop/);
  assert.match(research, /arrives in parts is no such limit: read on/);
  assert.match(research, /name the brief's reference in the note/);
  // Fields bookie_remember no longer takes: Pi refuses a call that uses them, and nothing is saved.
  for (const path of ["references/research.md", "references/checkpoints.md"])
    assert.doesNotMatch(read(path), /includeEvidence|evidenceCallIds/, path);
  assert.match(research, /partial status/);
});
