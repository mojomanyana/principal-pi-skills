/**
 * Content and ceiling guards for the crew step in the generated orchestrator contracts.
 *
 * orchestrator/SKILL.md (the skill) and agents/principal-orchestrator.md (the delegated agent) are
 * both rendered from contracts/orchestrator.md.tmpl. These tests read the two generated files,
 * because those are the bytes a model is handed; `npm run generate:check` separately proves they
 * still match the template. Every test runs against both files and names the template edit that
 * breaks it.
 *
 * None of this shows that a coordinator fits a better crew or routes a finding correctly; that
 * takes a behavioral measurement.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const GENERATED = ["orchestrator/SKILL.md", "agents/principal-orchestrator.md"];
const EXECUTING = ["qa", "red-team"];
const read = (rel) => readFileSync(resolve(root, rel), "utf8").replace(/\r\n/g, "\n");

function parts(rel) {
  const match = read(rel).match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  assert.ok(match, `${rel}: no frontmatter block`);
  return { frontmatter: match[1], body: match[2] };
}

/** The comma-separated value of one frontmatter key, or null when the key is absent. */
function toolLine(rel, key) {
  const line = parts(rel).frontmatter.match(new RegExp(`^${key}: (.+)$`, "m"));
  return line ? line[1].split(",").map((tool) => tool.trim()) : null;
}

/** The text under one "## Heading", up to the next heading, wrapped lines joined. */
function section(rel, heading) {
  const { body } = parts(rel);
  const start = body.indexOf(`## ${heading}\n`);
  assert.notEqual(start, -1, `${rel}: the "## ${heading}" section is missing`);
  return body.slice(start + heading.length + 4).split(/\n## /)[0].replace(/\s+/g, " ").trim();
}

/** The numbered coordination rules: { number, title, text }. */
function rules(rel) {
  const { body } = parts(rel);
  const start = body.indexOf("## Coordination Rules\n");
  assert.notEqual(start, -1, `${rel}: the "## Coordination Rules" section is missing`);
  const text = body.slice(start + "## Coordination Rules\n".length).split(/\n## /)[0];
  return text.split(/^(?=\d+\.\s)/m).filter((item) => item.trim()).map((item) => {
    const head = item.match(/^(\d+)\. \*\*(.+?):\*\*/);
    assert.ok(head, `${rel}: a rule must open with "N. **Title:**", got ${JSON.stringify(item.slice(0, 40))}`);
    return { number: Number(head[1]), title: head[2], text: item.replace(/\s+/g, " ").trim() };
  });
}

const has = (text, fragments, where) => {
  for (const fragment of fragments) {
    assert.ok(text.toLowerCase().includes(fragment.toLowerCase()), `${where} must keep: "${fragment}"`);
  }
};

for (const rel of GENERATED) {
  // Breaks if `agent:qa` or `agent:red-team` is removed from the `allowed-tools:` line, or from
  // the agent block's `tools:` line, in contracts/orchestrator.md.tmpl. The coordinator's grants
  // are explicit: without the entry it is told to use a specialist it cannot delegate to.
  test(`${rel}: the ceiling names both executing agents`, () => {
    const lines = [["allowed-tools", toolLine(rel, "allowed-tools")]];
    if (rel.startsWith("agents/")) lines.push(["tools", toolLine(rel, "tools")]);
    for (const [key, tools] of lines) {
      assert.ok(tools, `${rel}: the ${key} line is missing`);
      for (const role of EXECUTING) assert.ok(tools.includes(`agent:${role}`), `${rel} ${key} must name agent:${role}`);
    }
  });

  // Breaks if `delegate_chain` is named again in either tool line of contracts/orchestrator.md.tmpl. pi-daddy 2.0.0
  // removed the tool (its decision of 2026-12-11: never called in 282 benchmark sessions); a newer pi-daddy that
  // dropped its allowance for the name would refuse this orchestrator.
  test(`${rel}: the tool lines name no removed pi-daddy tool`, () => {
    const lines = [toolLine(rel, "allowed-tools")];
    if (rel.startsWith("agents/")) lines.push(toolLine(rel, "tools"));
    for (const tools of lines) {
      assert.ok(tools && tools.includes("delegate_all"), `${rel}: the governed delegation tools are listed`);
      assert.ok(!tools.includes("delegate_chain"), `${rel}: delegate_chain was removed in pi-daddy 2.0.0`);
    }
  });

  // Breaks if an `agent:<name>` grant is added or kept for a role this package does not ship as
  // a skill, for example after a role is renamed in scripts/generate-contracts.mjs but not here.
  test(`${rel}: every agent grant names a role this package ships`, () => {
    const grants = toolLine(rel, "allowed-tools").filter((tool) => tool.startsWith("agent:"));
    assert.ok(grants.length > 0);
    for (const grant of grants) {
      const role = grant.slice("agent:".length);
      assert.ok(existsSync(resolve(root, role, "SKILL.md")), `${rel}: ${grant} has no ${role}/SKILL.md`);
    }
  });

  // Breaks if the "Fit the Crew" section is deleted or moved below the coordination rules: the
  // step is what happens before the first delegation.
  test(`${rel}: the crew step comes before the coordination rules`, () => {
    const { body } = parts(rel);
    const crew = body.indexOf("## Fit the Crew\n");
    const coordination = body.indexOf("## Coordination Rules\n");
    assert.notEqual(crew, -1, `${rel}: the "## Fit the Crew" section is missing`);
    assert.ok(crew < coordination, `${rel}: "Fit the Crew" must precede "Coordination Rules"`);
    has(section(rel, "Fit the Crew"), ["Before delegating a multi-specialist effort"], `${rel} crew step`);
  });

  // Breaks if the deliverable no longer has to be restated as verbs, or if either half of the
  // restatement (what it must do, for whom) is cut.
  test(`${rel}: the crew step restates the deliverable as verbs`, () => {
    has(section(rel, "Fit the Crew"), ["restate the deliverable as verbs", "what it must do", "for whom"], `${rel} crew step`);
  });

  // Breaks if the methods are no longer named from the verbs, or if specialists are chosen
  // before the methods are.
  test(`${rel}: the crew step names the method each verb calls for`, () => {
    has(section(rel, "Fit the Crew"), ["Name the method each verb calls for", "choose the specialists that have it"], `${rel} crew step`);
  });

  // Breaks if the method brief is dropped, loses the evidence to return, or stops ruling out a
  // persona: "act as a senior QA engineer" would then pass as a brief.
  test(`${rel}: each specialist gets a method brief, not a persona`, () => {
    has(section(rel, "Fit the Crew"), [
      "Give each specialist a method brief",
      "a concrete method and the evidence to return",
      "not a persona",
    ], `${rel} crew step`);
  });

  // Breaks if the crew step stops saying what the two executing roles are for. The coordinator
  // is granted `agent:qa` and `agent:red-team`; this clause is the only text that tells it when.
  test(`${rel}: the crew step says what qa and red-team are for`, () => {
    has(section(rel, "Fit the Crew"), ["`qa` uses it", "`red-team` tries to break it"], `${rel} crew step`);
  });

  // Breaks if the crew step again sends `qa` and `red-team` at every built change, or drops the
  // medium-size bound (the 2026-11-30 benchmark: a complex task ran 8 children in Ambitious).
  test(`${rel}: the crew follows the task size`, () => {
    has(section(rel, "Fit the Crew"), [
      "large built work, `qa` uses it",
      "Size bounds the crew: medium work gets one builder and at most one reviewer.",
    ], `${rel} crew step`);
  });

  // Breaks if the routing rule is deleted, stops naming a source of findings, or sends findings
  // somewhere other than the specialist that owns the code at fault.
  test(`${rel}: findings are routed to the specialist that owns the code at fault`, () => {
    const rule = rules(rel).find((candidate) => candidate.title === "Route Findings");
    assert.ok(rule, `${rel}: "Coordination Rules" has no Route Findings rule`);
    has(rule.text, [
      "each finding from `qa`, `red-team` and the reviewers",
      "to the specialist that owns the code at fault",
    ], `${rel} Route Findings`);
  });

  // Breaks if a finding nobody resolved may be left out of the handoff.
  test(`${rel}: unresolved findings stay visible in the handoff`, () => {
    const rule = rules(rel).find((candidate) => candidate.title === "Route Findings");
    assert.ok(rule, `${rel}: "Coordination Rules" has no Route Findings rule`);
    has(rule.text, ["Keep unresolved findings visible in the handoff"], `${rel} Route Findings`);
  });

  // Breaks if adding the routing rule displaces one of the four earlier rules, or if the list is
  // left with repeated or skipped numbers.
  test(`${rel}: the four earlier coordination rules remain and the list is numbered 1..n`, () => {
    const items = rules(rel);
    const titles = items.map((item) => item.title);
    for (const title of [
      "Parallelize Independent Read-Only Work",
      "Serialize Conflicting Writers",
      "Pass Only Needed Context & Briefs",
      "Reconcile & Verify",
    ]) {
      assert.ok(titles.includes(title), `${rel}: coordination rule "${title}" is missing`);
    }
    assert.deepEqual(items.map((item) => item.number), items.map((_, index) => index + 1));
  });
}

// Breaks if `qa` or `red-team` is cut from the skill description's list of specialists, or if a
// role is named in that list without an `agent:` grant. The description is what routes a request
// to the coordinator, so it must not promise a specialist the coordinator cannot call.
test("the orchestrator skill description lists the specialists it is granted", () => {
  const { frontmatter } = parts("orchestrator/SKILL.md");
  const listed = frontmatter.replace(/\s+/g, " ").match(/across specialists \(([^)]+)\)/);
  assert.ok(listed, "orchestrator/SKILL.md: the description must keep its list of specialists");
  const names = listed[1].split(",").map((name) => name.trim());
  for (const role of EXECUTING) assert.ok(names.includes(role), `the description must list ${role}`);
  const grants = toolLine("orchestrator/SKILL.md", "allowed-tools").filter((tool) => tool.startsWith("agent:")).map((tool) => tool.slice(6));
  assert.deepEqual(names.filter((name) => !grants.includes(name)), [], "every listed specialist needs an agent grant");
});
