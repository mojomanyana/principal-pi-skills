import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8").replace(/\s+/g, " ");

test("request routing and design follow-ups preserve evidence and approval boundaries", () => {
  const routing = read("bootstrap/BOOTSTRAP.md");
  assert.match(routing, /For follow-ups, explain changes briefly/);
  assert.match(routing, /Reuse evidence\. Research only decision-changing gaps/);
  const design = read("architect/SKILL.md");
  assert.match(design, /measurement or user input is decisive, stop searching/);
  assert.match(design, /single most useful next decision/);
  assert.match(design, /Preserve the user's approval boundary/);
  const research = read("references/research.md");
  assert.match(research, /At a Scout limit, stop/);
  assert.match(research, /evidenceCallIds/);
  assert.match(research, /partial status/);
});
