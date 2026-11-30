/**
 * Content guards for the `/principal-deeper` workflow prompt.
 *
 * prompts/principal-deeper.md is hand-written, like prompts/principal-review-branch.md: it has
 * no template, so the shipped file is the source and these tests read it directly. The prompt
 * is model-facing text with no behavior of its own. What a unit test can hold is that each
 * instruction the prompt exists for is still on the page and in the right step. Every test
 * names the edit that breaks it.
 *
 * None of this shows that a model follows the prompt; that takes a behavioral measurement.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const raw = readFileSync(resolve(root, "prompts/principal-deeper.md"), "utf8").replace(/\r\n/g, "\n");
const frontMatter = raw.match(/^---\n([\s\S]*?)\n---\n/);
const body = frontMatter ? raw.slice(frontMatter[0].length) : raw;

// An instruction wrapped over two lines is still one instruction: compare single-spaced text so
// re-wrapping a paragraph is not a failure, while deleting or rewording its key terms is.
const flat = (text) => text.replace(/\s+/g, " ").trim();
const [preamble, ...steps] = body.split(/^(?=\d+\.\s)/m).map(flat);
// Look each step up by its own number, so deleting one step fails that step's tests and not its
// neighbors'.
const step = (number) => steps.find((text) => text.startsWith(`${number}. `)) ?? "";
const [state, rewrite, confirm] = [step(1), step(2), step(3)];

const has = (text, fragments, where) => {
  for (const fragment of fragments) {
    assert.ok(text.toLowerCase().includes(fragment.toLowerCase()), `${where} must keep: "${fragment}"`);
  }
};

// Breaks if the front matter block is removed, if `description` or `argument-hint` is renamed or
// emptied, or if the description gains a ": " or " #" that stops it being a plain YAML scalar.
// Pi parses this block as YAML and drops a template it cannot parse, so the command would vanish.
test("front matter gives Pi a description and the <task> argument hint", () => {
  assert.ok(frontMatter, "prompts/principal-deeper.md must open with a --- front matter block");
  const description = frontMatter[1].match(/^description: (.+)$/m)?.[1] ?? "";
  assert.ok(description.trim().length > 0, "description must not be empty");
  assert.doesNotMatch(description, /: | #|^[>|'"&*!%@`[{]/, "description must stay a plain one-line YAML scalar");
  assert.match(frontMatter[1], /^argument-hint: "<task>"$/m);
});

// Breaks if `$@` is deleted (the task never reaches the model), repeated, or joined by another
// placeholder Pi substitutes, such as `$1`, `$ARGUMENTS` or `${1:-x}` in an example.
test("the task is spliced in exactly once, with $@, before the steps", () => {
  const placeholders = body.match(/\$\{[^}]*\}|\$(?:ARGUMENTS|@|\d+)/g);
  assert.deepEqual(placeholders, ["$@"]);
  assert.ok(preamble.includes("$@"), "the task belongs in the opening line, ahead of step 1");
});

// Breaks if the "deeper ..., not a bigger one" framing is dropped, or if the line that holds the
// scope still while raising rigor is deleted or reworded to let the task grow.
test("asks for a deeper version of the task, not a bigger one", () => {
  has(preamble, ["deeper version", "not a bigger one", "Keep the scope", "raise the rigor"], "the opening");
});

// Breaks if a step is added, removed, merged or renumbered, or if the order changes so that the
// request is rewritten before the four statements or work starts before the confirmation.
test("three numbered steps in order: state, rewrite, confirm", () => {
  assert.deepEqual(steps.map((text) => text.match(/^\d+/)?.[0]), ["1", "2", "3"]);
  has(state, ["State four things first"], "step 1");
  has(rewrite, ["Rewrite the request"], "step 2");
  has(confirm, ["Show the rewritten request"], "step 3");
});

// Breaks if question 1 is removed from step 1: what a top professional would do beyond the ask.
test("step 1 asks what a top professional would do that the request does not ask for", () => {
  has(state, ["top professional", "does not ask for"], "step 1");
});

// Breaks if question 2 is removed from step 1: the rawest material to start from.
test("step 1 asks for the rawest material a professional would start from", () => {
  has(state, ["rawest material", "start from"], "step 1");
});

// Breaks if question 3 is removed from step 1, if "not expert personas" is dropped so a role name
// counts as a method, or if the model no longer has to say what its current tools cannot do.
test("step 1 asks for concrete methods and instruments, not personas, and the tool gaps", () => {
  has(state, ["concrete methods and instruments", "not expert personas", "current tools cannot do"], "step 1");
});

// Breaks if question 4 is removed from step 1, or if the judge is allowed to be the model or the
// user: the check has to come from something other than either.
test("step 1 asks what, other than the model or the user, would show the result is right", () => {
  has(state, ["other than you or the user", "show the result is right"], "step 1");
});

// Breaks if any one of the four things the rewritten request must ask for is deleted from step 2:
// the outcome, the measurable target, the outside check, or the wrong answer the check must catch.
test("step 2 rewrites the request to ask for outcome, target, outside check and a wrong answer", () => {
  has(rewrite, ["from those answers"], "step 2");
  has(rewrite, ["the outcome that must be true when the work is done"], "step 2");
  has(rewrite, ["a specific measurable target where one exists"], "step 2");
  has(rewrite, ["the outside check"], "step 2");
  has(rewrite, ["one plausible wrong answer", "the check must catch"], "step 2");
});

// Breaks if step 3 stops showing the rewritten request, stops waiting, no longer lets the user
// confirm or edit it, or no longer places that before the work starts.
test("step 3 shows the rewritten request and waits for the user before starting the work", () => {
  has(confirm, ["Show the rewritten request", "wait", "confirm or edit", "before starting the work"], "step 3");
});

// Breaks if the non-interactive sentence is removed (a run nobody can answer would stall at the
// confirmation), or if it no longer tells the model to say that it went ahead.
test("step 3 proceeds in a non-interactive run and says that it did", () => {
  has(confirm, ["non-interactive run", "nobody can answer", "proceed with the rewritten request", "say that you did"], "step 3");
});

// Breaks if the body reaches 250 words. The prompt is meant to stay short; the count uses the
// same whitespace split as scripts/check-word-budgets.mjs.
test("the body stays under 250 words", () => {
  const words = body.trim().split(/\s+/).filter(Boolean).length;
  assert.ok(words < 250, `prompt body is ${words} words; keep it under 250`);
});
