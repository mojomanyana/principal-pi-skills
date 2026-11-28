/**
 * Content guards for the Outcome Contract in the generated plan contracts.
 *
 * plan/SKILL.md (the skill) and agents/principal-plan.md (the delegated agent) are both rendered
 * from contracts/plan.md.tmpl. These tests read the two generated files, because those are the
 * bytes a model is handed; `npm run generate:check` separately proves they still match the
 * template. Every test runs against both files and names the template edit that breaks it.
 *
 * None of this shows that a model writes a good contract; that takes a behavioral measurement.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const GENERATED = ["plan/SKILL.md", "agents/principal-plan.md"];
const HEADING = "## Required Plan Contents\n";

/** The numbered items under "Required Plan Contents", wrapped lines joined: { number, title, text }. */
function planItems(path) {
  const file = readFileSync(resolve(root, path), "utf8").replace(/\r\n/g, "\n");
  const start = file.indexOf(HEADING);
  assert.notEqual(start, -1, `${path}: the "Required Plan Contents" section is missing`);
  const section = file.slice(start + HEADING.length).split(/\n\s*\n|\n## /)[0];
  return section.split(/^(?=\d+\.\s)/m).filter((item) => item.trim()).map((item) => {
    const head = item.match(/^(\d+)\. \*\*(.+?):\*\*/);
    assert.ok(head, `${path}: a plan item must open with "N. **Title:**", got ${JSON.stringify(item.slice(0, 40))}`);
    return { number: Number(head[1]), title: head[2], text: item.replace(/\s+/g, " ").trim() };
  });
}

const outcomeContract = (path) => {
  const item = planItems(path).find((candidate) => candidate.title === "Outcome Contract");
  assert.ok(item, `${path}: "Required Plan Contents" has no Outcome Contract item`);
  return item.text;
};

const has = (text, fragments, where) => {
  for (const fragment of fragments) {
    assert.ok(text.toLowerCase().includes(fragment.toLowerCase()), `${where} must keep: "${fragment}"`);
  }
};

for (const path of GENERATED) {
  // Breaks if the Outcome Contract item is deleted from contracts/plan.md.tmpl, renamed, moved
  // below another item, or wrapped in a {{#skill}} / {{#agent}} block so one output loses it.
  test(`${path}: the plan opens with the Outcome Contract`, () => {
    const [first] = planItems(path);
    assert.deepEqual({ number: first.number, title: first.title }, { number: 1, title: "Outcome Contract" });
  });

  // Breaks if part 1 is removed: the contract would list checks without the outcome they are for.
  test(`${path}: the Outcome Contract states what must be true when the work is done`, () => {
    has(outcomeContract(path), ["what must be true when the work is done"], `${path} Outcome Contract`);
  });

  // Breaks if part 2 is removed, or if "outside the model" is dropped so that the model's own
  // judgment of its work counts as the check.
  test(`${path}: the Outcome Contract names an observable check that runs outside the model`, () => {
    has(outcomeContract(path), ["an observable check", "something outside the model can run"], `${path} Outcome Contract`);
  });

  // Breaks if part 3 is removed, if the target stops being "specific" and "hard", or if it is no
  // longer limited to tasks that have a measurable dimension.
  test(`${path}: the Outcome Contract sets a specific hard target where the task is measurable`, () => {
    has(outcomeContract(path), ["a specific hard target", "where the task has a measurable dimension"], `${path} Outcome Contract`);
  });

  // Breaks if part 4 is removed, or if the check no longer has to catch the wrong answer.
  test(`${path}: the Outcome Contract names one plausible wrong answer the check must catch`, () => {
    has(outcomeContract(path), ["one plausible wrong answer", "the check must catch"], `${path} Outcome Contract`);
  });

  // Breaks if the per-step Verification Contract is deleted, folded into the Outcome Contract, or
  // moved ahead of it. The Outcome Contract covers the whole task; this item still covers each step.
  test(`${path}: the per-step Verification Contract stays, after the Outcome Contract`, () => {
    const items = planItems(path);
    const verification = items.find((item) => item.title === "Verification Contract");
    assert.ok(verification, `${path}: the Verification Contract item is missing`);
    assert.ok(verification.number > 1, "the Verification Contract follows the Outcome Contract");
    has(verification.text, ["executable commands", "each step must prove"], `${path} Verification Contract`);
  });

  // Breaks if adding the Outcome Contract displaces one of the four earlier items, or if the list
  // is left with repeated or skipped numbers because the items after an insertion were not renumbered.
  test(`${path}: the four earlier plan items remain and the list is numbered 1..n`, () => {
    const items = planItems(path);
    const titles = items.map((item) => item.title);
    for (const title of ["Invariants & Boundaries", "Ordered Steps", "Verification Contract", "Open Decisions / Risks"]) {
      assert.ok(titles.includes(title), `${path}: plan item "${title}" is missing`);
    }
    assert.deepEqual(items.map((item) => item.number), items.map((_, index) => index + 1));
  });
}
