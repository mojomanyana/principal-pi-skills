// Breaks if Principal goes back to asking for fresh, complete sign-off after any change, or to having the model
// start its own review of medium work. In the 2026-12-01 release benchmark (pi-daddy 1.4.0 with Principal 7.1.0)
// every Standard and Ambitious complex task stated `Size: medium` or `Size: large` and still ran three to five
// reviews per request: each small fix after a passing review was followed by another complete review. In the runs
// that followed, Standard still took 17 to 18 model calls where plain Pi took about 7: the model started a review,
// fixed its findings, and the harness's sign-off review then asked for the opposite. pi-daddy now gives a delivered
// change in Standard one independent check, the sign-off review it asks for itself, and refuses a review the model
// starts at medium (its AGENTS.md decisions of 2026-12-02 and 2026-12-03); change both together. Since pi-daddy
// 2.0.0 (decision 2026-12-11) the harness asks for that review only when the request asks for one or verify is on,
// and allows a review during the work at large size or when the request asks for one, in either mode.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const read = (path) => readFileSync(resolve(root, path), "utf8").replace(/\s+/g, " ");
const changeOnly = /after a passing review, a later fix gets a check of only what changed/i;

// The text is mode-neutral: pi-daddy 2.0.0 refuses a review the model starts at medium in both modes unless the
// request asks for one.
const signoff = /sign-off review of the finished change/;
const duringWork = /reviews during the work belong to large work or a request for one/i;

test("bootstrap: no standing instruction about reviews; the texts that count them by size say what the sizes are", () => {
  assert.doesNotMatch(read("bootstrap/BOOTSTRAP.md"), /review|sign-off/i);
  for (const path of ["review/SKILL.md", "prompts/principal-feature.md", "prompts/principal-bugfix.md", "prompts/principal-refactor.md"]) {
    const text = read(path);
    assert.match(text, /Small is one or two files whose behaviour the request or a test already fixes; large is a new module or contract, or a shared boundary; medium is anything between\./, path);
    assert.ok(text.indexOf("Small is one or two files") < text.search(/Medium work gets one review|At medium, start no review/), path);
  }
});

// Breaks if a text the model reads sends it to a skill it is no longer shown (only review, debug and plan are).
test("workflow prompts give the step itself instead of the name of a hidden skill", () => {
  for (const path of ["prompts/principal-feature.md", "prompts/principal-bugfix.md", "prompts/principal-refactor.md"])
    assert.doesNotMatch(read(path), /`(?:architect|build|git-ops|investigate|orchestrator|refactor|qa|red-team|test-engineer|review-security|review-perf)`/, path);
  assert.match(read("review/SKILL.md"), /name the next step, not a skill to load/);
});

test("build, review and refactor right-sizing: no self-started review at medium, one sign-off review when the harness asks", () => {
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
    assert.match(text, signoff, path);
    assert.match(text, /harness asks for/, path);
    assert.match(text, duringWork, path);
    assert.match(text, /a second reviewer only with a distinct question/, path);
    assert.match(text, changeOnly, path);
    assert.match(text, /not a fresh complete review/, path);
    assert.doesNotMatch(text, /one reviewer at medium|at most one reviewer/, path);
  }
  for (const path of ["build/SKILL.md", "agents/principal-build.md", "refactor/SKILL.md", "agents/principal-refactor.md"])
    assert.match(
      read(path),
      /At medium, start no review yourself: one sign-off review of the finished change happens when the harness asks for it\./,
      path,
    );
  // The reviewer's own copy describes the rule and does not tell a reviewer to start no review.
  for (const path of ["review/SKILL.md", "agents/principal-review.md"]) {
    assert.match(read(path), /Medium work gets one review, the sign-off review of the finished change that the harness asks for\./, path);
    assert.doesNotMatch(read(path), /start no review yourself/, path);
  }
  assert.match(read("agents/principal-review.md"), /When the assignment is a fix, change or evidence check, inspect only what it lists/);
});

// Breaks if the sign-off reviewer's contract stops deferring to the runtime's definition of a blocker and its answer
// format, or stops telling UNVERIFIED (no blocker, something unconfirmed) from FAIL. pi-daddy decision 2026-12-04: the
// Luna reviewer check failed most correct deliveries on findings no request asked for.
test("the sign-off reviewer follows the assignment's definition of a blocker and reads runs from its evidence", () => {
  const agent = read("agents/principal-review.md");
  assert.match(agent, /The assignment's definition of a\s+blocker and its answer format replace this contract's severity rules and output format/);
  assert.match(agent, /notes never fail the review/);
  assert.match(agent, /Judge runs from the\s+evidence section the runtime recorded/);
  assert.match(agent, /`VERDICT: UNVERIFIED` means no blocker and something the request asks is unconfirmed/);
  assert.doesNotMatch(read("review/SKILL.md"), /assignment's definition of a/, "an interactive review keeps its own rules");
});

test("workflow prompts and README: review at medium is the sign-off the harness asks for, with no fresh sign-off after every change", () => {
  for (const path of ["prompts/principal-feature.md", "prompts/principal-bugfix.md", "prompts/principal-refactor.md"]) {
    const text = read(path);
    assert.match(
      text,
      /Review count follows size: none at small\. At medium, start no review yourself: one sign-off review of the finished change happens when the harness asks for it\./,
      path,
    );
    assert.match(text, duringWork, path);
    assert.match(text, /Where a review during the work applies, or the user asked for one, run independent cold review/, path);
    assert.match(text, /When the harness asks for sign-off, give one read-only reviewer the complete change/, path);
    assert.match(text, changeOnly, path);
    assert.doesNotMatch(text, /requires sign-off again/, path);
    assert.doesNotMatch(text, /one reviewer at medium|For a reviewed delivery, obtain independent sign-off/, path);
  }
  const readme = read("README.md");
  assert.match(readme, /At medium the coordinator starts no review itself: one sign-off review of the finished change happens when the harness asks for it/);
  assert.match(readme, duringWork);
  assert.match(readme, changeOnly);
  assert.doesNotMatch(readme, /A subsequent change needs fresh sign-off|one reviewer at medium/);
});

// Breaks if the reviewer's verdict form grows back the fields the 2026-12-02 strategy review measured as cost
// without use (authority, candidate, intent, judgments, requirement reconciliation, workspace, top concern), or if a
// blocker stops carrying what shows it: an input, a request line or a broken caller.
test("the review verdict form is the verdict, what was checked and findings that show their defect", () => {
  for (const path of ["review/SKILL.md", "agents/principal-review.md"]) {
    const form = read(path).split("## Output — review verdict")[1].split("## Output — BLOCKED")[0];
    for (const field of ["Verdict:", "Scope:", "Checked:", "Findings:", "Evidence gaps:", "Follow-ups:", "Next:"])
      assert.ok(form.includes(field), `${path}: ${field}`);
    for (const gone of ["Authority:", "Candidate:", "Intent:", "Judgments:", "Requirement reconciliation:", "Workspace:", "Top concern:", "Verified:"])
      assert.ok(!form.includes(gone), `${path}: ${gone} is back`);
    assert.match(form, /\[BLOCKER\] file:line — <defect, with the input, request line or broken caller that shows it>/);
  }
});
