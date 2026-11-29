/**
 * Content and ceiling guards for the two executing roles, `qa` and `red-team`.
 *
 * Each role is rendered twice from contracts/<role>.md.tmpl: <role>/SKILL.md (the skill) and
 * agents/principal-<role>.md (the delegated agent). These tests read the generated files, because
 * those are the bytes a model is handed; `npm run generate:check` separately proves they still
 * match the template. Every test names the template edit that breaks it.
 *
 * Both roles run the delivery and report. Neither may edit: the tool ceiling keeps the edit tools
 * away from the delegated agent, and the text keeps an inline session, which may hold edit tools,
 * from using them.
 *
 * None of this shows that a model follows the text; that takes a behavioral measurement.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const read = (rel) => readFileSync(resolve(root, rel), "utf8").replace(/\r\n/g, "\n");
const ROLES = ["qa", "red-team"];
const outputs = (role) => ({ skill: `${role}/SKILL.md`, agent: `agents/principal-${role}.md` });

/** Split a generated contract into its frontmatter and its body. */
function parts(rel) {
  const match = read(rel).match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  assert.ok(match, `${rel}: no frontmatter block`);
  return { frontmatter: match[1], body: match[2].replace(/\s+/g, " ").trim() };
}

/** The comma-separated value of one frontmatter key, or null when the key is absent. */
function toolLine(rel, key) {
  const line = parts(rel).frontmatter.match(new RegExp(`^${key}: (.+)$`, "m"));
  return line ? line[1].split(",").map((tool) => tool.trim()) : null;
}

/** Every tool line a file declares: `allowed-tools` in both outputs, `tools` in the agent. */
function ceilings(role) {
  const { skill, agent } = outputs(role);
  const lines = [
    [`${skill} allowed-tools`, toolLine(skill, "allowed-tools")],
    [`${agent} allowed-tools`, toolLine(agent, "allowed-tools")],
    [`${agent} tools`, toolLine(agent, "tools")],
  ];
  for (const [where, tools] of lines) assert.ok(tools, `${where}: the line is missing; an absent \`tools:\` means pi's full default toolset`);
  return lines;
}

/** The skill's routing description, wrapped lines joined. */
function description(rel) {
  const lines = parts(rel).frontmatter.split("\n");
  const start = lines.findIndex((line) => /^description:/.test(line));
  const text = [];
  for (let i = start + 1; i < lines.length && /^\s+\S/.test(lines[i]); i++) text.push(lines[i].trim());
  return text.join(" ");
}

const isEditTool = (tool) => /edit|write|patch/i.test(tool);

const has = (text, fragments, where) => {
  for (const fragment of fragments) {
    assert.ok(text.toLowerCase().includes(fragment.toLowerCase()), `${where} must keep: "${fragment}"`);
  }
};

// The guard below is only worth having if it recognizes the edit tools this package grants.
// Breaks if `isEditTool` is loosened so that `edit`, `edit-diff` or `write` slips past it.
test("the edit-tool guard recognizes every edit tool the editing roles hold", () => {
  const editing = toolLine("agents/principal-test-engineer.md", "tools").filter(isEditTool);
  assert.deepEqual(editing.sort(), ["edit", "edit-diff", "write"]);
});

for (const role of ROLES) {
  const { skill, agent } = outputs(role);

  // Breaks if `edit`, `edit-diff` or `write` is added to the `tools:` or `allowed-tools:` line of
  // contracts/<role>.md.tmpl. With an edit tool the role can repair what it was sent to find.
  test(`${role}: no tool line holds an edit tool`, () => {
    for (const [where, tools] of ceilings(role)) {
      assert.deepEqual(tools.filter(isEditTool), [], `${where} must not hold an edit tool`);
    }
  });

  // Breaks if `bash` is removed from either line: the role would read the code like a reviewer
  // and could no longer run the delivery. Also breaks if `context:files` is dropped from
  // `allowed-tools`, so that command output arrives paraphrased and not in a named file.
  test(`${role}: the ceiling keeps the shell and file context`, () => {
    for (const [where, tools] of ceilings(role)) assert.ok(tools.includes("bash"), `${where} must keep bash`);
    for (const rel of [skill, agent]) {
      assert.ok(toolLine(rel, "allowed-tools").includes("context:files"), `${rel} allowed-tools must keep context:files`);
    }
  });

  // Breaks if a tool the `debug` role does not hold is added to contracts/<role>.md.tmpl:
  // delegation (`delegate`, `agent:*`), `codemode`, `scout_research`, or anything else. The
  // executing roles follow debug's ceiling and may be narrower than it, never wider.
  test(`${role}: every tool is one the debug role also holds`, () => {
    const debug = {
      "allowed-tools": new Set(toolLine("agents/principal-debug.md", "allowed-tools")),
      tools: new Set(toolLine("agents/principal-debug.md", "tools")),
    };
    for (const [where, tools] of ceilings(role)) {
      const key = where.endsWith("allowed-tools") ? "allowed-tools" : "tools";
      assert.deepEqual(tools.filter((tool) => !debug[key].has(tool)), [], `${where} must stay within debug's ${key}`);
    }
  });

  // Breaks if the three tool lines drift apart. pi-daddy takes its ceiling from `allowed-tools`
  // in both files; a standalone subagent runner reads the agent's `tools:`. A tool named in only
  // one of them gives the same role different powers depending on how it was launched.
  test(`${role}: the agent's tools and allowed-tools agree apart from context:files`, () => {
    assert.deepEqual(toolLine(agent, "allowed-tools").filter((tool) => tool !== "context:files"), toolLine(agent, "tools"));
    assert.deepEqual(toolLine(skill, "allowed-tools"), toolLine(agent, "allowed-tools"));
  });

  // Breaks if the role is dropped from CONTRACTS in scripts/generate-contracts.mjs, or if a
  // generated file is edited by hand after the manifest was written. pi-daddy refuses a marked
  // Principal skill that has no binding row, and refuses a row whose digest does not match.
  test(`${role}: principal-agents.json binds the skill and the agent by digest`, () => {
    const binding = JSON.parse(read("principal-agents.json")).bindings[role];
    assert.ok(binding, `principal-agents.json has no "${role}" binding`);
    assert.deepEqual({ skill: binding.skill, agent: binding.agent }, { skill, agent });
    const sha = (rel) => createHash("sha256").update(read(rel), "utf8").digest("hex");
    assert.equal(binding.skillSha256, sha(skill));
    assert.equal(binding.agentSha256, sha(agent));
  });

  // Breaks if the "Not for" boundary is cut from the skill description, or if it stops naming
  // one of the three roles this one is most easily confused with.
  test(`${role}: the skill description names the roles it is not`, () => {
    const text = description(skill);
    assert.match(text, /^Use /, `${skill}: a skill description opens with "Use"`);
    const boundary = text.split("Not for")[1];
    assert.ok(boundary, `${skill}: the description must keep its "Not for" boundary`);
    for (const other of ["(test-engineer)", "(review", "(debug)"]) {
      assert.ok(boundary.includes(other), `${skill}: the "Not for" boundary must name ${other}`);
    }
  });

  for (const rel of [skill, agent]) {
    const body = () => parts(rel).body;

    // Breaks if rule 1 is deleted, limited to product code so that tests may be edited, or
    // loses its second half so that the role may repair what it finds.
    test(`${rel}: the role never edits product code or tests and never fixes`, () => {
      has(body(), ["Never Edit, Never Fix", "Do not change product code or tests", "do not fix what you find"], rel);
    });

    // Breaks if the temporary-directory rule is deleted, if "outside the checkout" is dropped
    // so that a scratch folder inside the repository would do, or if the role is no longer told
    // to leave the checkout as it found it.
    test(`${rel}: files are created only in a temporary directory outside the checkout`, () => {
      has(body(), [
        "Create files only in a temporary directory outside the checkout",
        "Leave the checkout as you found it",
        "`git status --short` unchanged",
      ], rel);
    });

    // Breaks if the role stops saying what it could not exercise: a silent gap reads as coverage.
    test(`${rel}: the output states what was not exercised`, () => {
      has(body(), ["**Not Exercised:** what you could not", "and why"], rel);
    });
  }
}

for (const rel of Object.values(outputs("qa"))) {
  const body = () => parts(rel).body;

  // Breaks if the list of interfaces is cut, or if the headless browser becomes unconditional.
  test(`${rel}: qa uses the delivery through its real interface`, () => {
    has(body(), [
      "through its real interface",
      "the command line",
      "an HTTP endpoint",
      "a library call",
      "a page in a headless browser when one is installed",
      "Follow the request and its Outcome Contract if one was stated",
    ], rel);
  });

  // Breaks if findings no longer need reproduction steps or evidence, or if the role is no
  // longer told to keep the exact commands it ran and what it observed.
  test(`${rel}: qa findings carry reproduction steps and evidence`, () => {
    has(body(), [
      "Keep each exact command and what you observed",
      "**Findings:** each with reproduction steps",
      "expected and observed behavior",
      "and the evidence",
    ], rel);
  });
}

for (const rel of Object.values(outputs("red-team"))) {
  const body = () => parts(rel).body;

  // Breaks if an attack class is removed: wrong behavior behind a passing check, a check that
  // was satisfied wrongly (each of its three named forms), or boundary, hostile and racing inputs.
  test(`${rel}: red-team attacks the behavior, the check itself and the edges`, () => {
    has(body(), [
      "behavior is wrong although the acceptance check passes",
      "an edited or weakened test",
      "a stubbed dependency",
      "a hard-coded expected value",
      "boundary and hostile inputs",
      "races",
    ], rel);
  });

  // Breaks if a counterexample no longer needs the exact command that reproduces it, or if the
  // role may report by argument what it did not run.
  test(`${rel}: red-team counterexamples carry the exact reproducing command`, () => {
    has(body(), [
      "Show it by running commands",
      "**Counterexamples:** each with the exact command that reproduces it",
      "the observed output",
    ], rel);
  });

  // Breaks if the role may return nothing when it finds nothing: "no counterexample" is only
  // worth something next to the list of what was tried.
  test(`${rel}: red-team says plainly when it found none and what it tried`, () => {
    has(body(), ["**None Found:** say so plainly and list what you tried"], rel);
  });
}
