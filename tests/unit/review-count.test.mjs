// Breaks if Principal goes back to asking for fresh, complete sign-off after any change, or stops tying the number
// of reviews to the stated size. In the 2026-12-01 release benchmark (pi-daddy 1.4.0 with Principal 7.1.0) every
// Standard and Ambitious complex task stated `Size: medium` or `Size: large` and still ran three to five reviews per
// request: each small fix after a passing review was followed by another complete review. pi-daddy 1.5 enforces the
// same rule (its AGENTS.md decision of 2026-12-02); change both together.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const read = (path) => readFileSync(resolve(root, path), "utf8").replace(/\s+/g, " ");
const changeOnly = /after a passing review, a later fix gets a check of only what changed/i;

test("bootstrap: no review at small, and a fix after a passing review gets a change-only check", () => {
  const text = read("bootstrap/BOOTSTRAP.md");
  assert.match(text, /No skill file, plan, discovery sweep, new test file, review or delegation\./);
  assert.match(text, /one reviewer at medium, a second with a distinct question at large, more only on request/);
  assert.match(text, /Reviewed work needs sign-off; after a passing review, a later fix gets a check of only what changed\./);
  assert.doesNotMatch(text, /rechecks it|changes after approval/);
});

test("build, review and refactor right-sizing say review count follows size", () => {
  for (const path of [
    "build/SKILL.md",
    "agents/principal-build.md",
    "review/SKILL.md",
    "agents/principal-review.md",
    "refactor/SKILL.md",
    "agents/principal-refactor.md",
  ]) {
    const text = read(path);
    assert.match(text, /## Right-sizing Review count follows size|Review count follows size:/, path);
    assert.match(text, changeOnly, path);
    assert.match(text, /not a fresh complete review/, path);
  }
  assert.match(read("build/SKILL.md"), /none at small, one reviewer at medium, a second with a distinct question at large/);
  assert.match(read("agents/principal-review.md"), /When the assignment is a fix or change check, inspect only the listed files/);
});

test("workflow prompts and README no longer ask for fresh sign-off after every change", () => {
  for (const path of ["prompts/principal-feature.md", "prompts/principal-bugfix.md", "prompts/principal-refactor.md"]) {
    const text = read(path);
    assert.match(text, /Review count follows size: none at small, one reviewer at medium/, path);
    assert.match(text, changeOnly, path);
    assert.doesNotMatch(text, /requires sign-off again/, path);
  }
  const readme = read("README.md");
  assert.match(readme, changeOnly);
  assert.doesNotMatch(readme, /A subsequent change needs fresh sign-off/);
});
