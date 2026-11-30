// Breaks if Principal goes back to ending on a question when requirements conflict. In the 2026-11-30 benchmark
// task split-bill ("everyone pays exactly the same amount, and the shares always add up to the total"), a
// non-interactive run read build/SKILL.md, asked how to split 100 cents three ways, and delivered no code.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const read = (path) => readFileSync(resolve(root, path), "utf8").replace(/\s+/g, " ");

test("bootstrap resolves a conflict itself and asks only before irreversible harm someone can answer", () => {
  const text = read("bootstrap/BOOTSTRAP.md");
  assert.match(text, /Conflicting or unclear requirements: implement the stronger-guarantee or easier-to-undo reading/);
  assert.match(text, /naming the conflict, your choice and how to switch/);
  assert.match(text, /Ask only if every reading risks irreversible harm and someone can answer\./);
});

test("build implements one reading and reports the conflict instead of blocking on it", () => {
  for (const path of ["build/SKILL.md", "agents/principal-build.md"]) {
    const text = read(path);
    assert.match(text, /conflict or read two ways are not a missing definition/, path);
    assert.match(text, /keeps the stronger guarantee or is easiest to reverse, apply it consistently/, path);
    assert.match(text, /what conflicted, what you chose and how to switch/, path);
    assert.match(
      text,
      /only when every reading risks irreversible or costly harm \(data loss, security, money, public API breakage\) and someone can answer/,
      path,
    );
    assert.match(text, /Assumptions: <material assumptions; each requirement conflict, the reading chosen and how to switch>/, path);
    assert.doesNotMatch(text, /escalate a material scope\/API tradeoff or contradiction/, path);
  }
  assert.match(read("agents/principal-build.md"), /return the question under `Blocked:` with `Next: blocked`/);
});

test("plan and architect pick a reading when nobody can answer", () => {
  for (const path of ["plan/SKILL.md", "agents/principal-plan.md"])
    assert.match(read(path), /plan the reading that keeps the stronger guarantee or is easiest to reverse and say how to switch/, path);
  assert.match(read("architect/SKILL.md"), /genuinely missing and someone can answer\. Otherwise recommend the reading/);
});
