#!/usr/bin/env node
/**
 * Render dual-use skill/agent contracts plus the namespaced workflow prompts from source
 * templates.
 *
 * `plan`, `build`, `review`, `debug` and `investigate` each exist twice: an interactive contract loaded as a skill,
 * and a single-shot contract handed to a subagent as its system prompt. The two are 74–84%
 * identical, and that shared majority is the whole problem — a rule edited in one and not
 * the other is a silent divergence, and it has happened: the D-scenarios once tested a
 * contract no agent had been handed. CI grew an agents-lockstep check to catch it, but that
 * check only proves both files were *touched*, never that they still agree.
 *
 * So the shared text lives once, in contracts/<skill>.md.tmpl, and the divergences are
 * explicit:
 *
 *     {{#skill}} …only in <skill>/SKILL.md… {{/skill}}
 *     {{#agent}} …only in agents/principal-<skill>.md… {{/agent}}
 *     {{#feature}} / {{#bugfix}} / {{#refactor}} select workflow-specific steps; unblocked text is shared.
 *
 * Anything outside a block appears in both. Marker lines are consumed; they never reach the
 * output. Blocks do not nest — a nested marker is an error rather than a guess.
 *
 * A line starting with `{{!` is a template comment and is dropped from both outputs. That is
 * how the templates carry a do-not-hand-edit warning without adding a byte to the prompts.
 *
 * ## Why the generated files carry no "generated" banner
 *
 * These files are model-facing prompts. Keep ownership notices in source templates rather
 * than spending runtime context on them. Historical scorecards do not establish behavior
 * of current candidate bytes; changing prompts requires fresh behavioral measurement.
 *
 * `--check` replaces it, and protects better: a hand-edit fails CI with the exact diff,
 * whereas a banner only asks politely. The templates carry the warning instead, since the
 * template is the file a person opens to make a change.
 *
 * Usage:
 *   node scripts/generate-contracts.mjs           write all generated files
 *   node scripts/generate-contracts.mjs --check    render in memory, diff, exit 1 on drift
 */

import { mkdirSync, readFileSync, writeFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const CONTRACTS = [
  "architect",
  "build",
  "review",
  "debug",
  "plan",
  "investigate",
  "review-security",
  "review-perf",
  "test-engineer",
  "orchestrator",
  "refactor",
  "qa",
  "red-team",
];

/**
 * Two outputs per contract:
 *
 *   skill  <skill>/SKILL.md            the interactive contract
 *   agent  agents/principal-<skill>.md the subagent contract, under a collision-proof name
 *
 * The agent is namespaced because agent names are a flat global registry in the pi agents
 * directory: a bare `plan.md` from this package and a `plan.md` from anywhere else are the
 * same slot, and whichever lands second wins silently. `principal-*` is the only name this
 * package ever installs.
 *
 * It is generated rather than copied for the reason PR 3 exists: a hand-maintained third
 * copy of an 80%-shared contract is a third chance to drift.
 */
export const MODES = {
  skill: { block: "skill", path: (s) => `${s}/SKILL.md`, name: (s) => s },
  agent: { block: "agent", path: (s) => `agents/principal-${s}.md`, name: (s) => `principal-${s}` },
};

export const WORKFLOW_MODES = {
  feature: { block: "feature", path: "prompts/principal-feature.md" },
  bugfix: { block: "bugfix", path: "prompts/principal-bugfix.md" },
  refactor: { block: "refactor", path: "prompts/principal-refactor.md" },
};

const OPEN = /^\{\{#(skill|agent|feature|bugfix|refactor)\}\}$/;
const CLOSE = /^\{\{\/(skill|agent|feature|bugfix|refactor)\}\}$/;
const COMMENT = /^\{\{!/;

/**
 * Strip every block not belonging to `mode`, and unwrap the ones that do.
 * Line-based on purpose: a marker owns its whole line, so rendering can never leave a
 * fragment behind or split a line that carries prompt text.
 */
export function render(template, mode, source = "<template>", vars = {}) {
  const out = [];
  let open = null;
  let openLine = 0;
  const subst = (line) =>
    line.replace(/\{\{([a-z]+)\}\}/g, (whole, key) => {
      if (!(key in vars)) throw new Error(`${source}: unknown template variable ${whole}`);
      return vars[key];
    });

  template.split("\n").forEach((line, i) => {
    if (COMMENT.test(line)) return;
    const o = line.match(OPEN);
    if (o) {
      if (open) throw new Error(`${source}:${i + 1}: {{#${o[1]}}} inside an unclosed {{#${open}}} opened at line ${openLine} — blocks do not nest`);
      open = o[1];
      openLine = i + 1;
      return;
    }
    const c = line.match(CLOSE);
    if (c) {
      if (!open) throw new Error(`${source}:${i + 1}: {{/${c[1]}}} with no matching open`);
      if (c[1] !== open) throw new Error(`${source}:${i + 1}: {{/${c[1]}}} closes a {{#${open}}} opened at line ${openLine}`);
      open = null;
      return;
    }
    if (open === null || open === mode) out.push(subst(line));
  });

  if (open) throw new Error(`${source}: {{#${open}}} opened at line ${openLine} is never closed`);
  return out.join("\n");
}

export function renderWorkflow(template, spec, source = "contracts/workflows.md.tmpl") {
  return render(template, spec.block, source);
}

/** Runtime binding identity comes from the same rendered bytes, never a separate copy. */
export function renderAgentManifest(outputs) {
  const byPath = new Map();
  for (const output of outputs) {
    if (byPath.has(output.path)) throw new Error(`duplicate generated path: ${output.path}`);
    byPath.set(output.path, output.rendered);
  }
  const digest = path => {
    const bytes = byPath.get(path);
    if (typeof bytes !== "string") throw new Error(`missing generated binding: ${path}`);
    return createHash("sha256").update(bytes, "utf8").digest("hex");
  };
  const bindings = {};
  for (const phase of CONTRACTS) {
    const skill = MODES.skill.path(phase), agent = MODES.agent.path(phase);
    bindings[phase] = { skill, agent, skillSha256: digest(skill), agentSha256: digest(agent) };
  }
  return `${JSON.stringify({ version: 1, package: "principal-pi-skills", bindings }, null, 2)}\n`;
}
// Importing this file (the unit tests do) must not run the CLI — otherwise `node --test`
// would rewrite generated contracts as a side effect of loading the module under test.
const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1]);
if (!invokedDirectly) {
  // exported for tests
} else main();

function main() {
const check = process.argv.includes("--check");
const drift = [];
let written = 0;

const outputs = [];
for (const contract of CONTRACTS) {
  const rel = `contracts/${contract}.md.tmpl`;
  const template = readFileSync(join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
  for (const mode of Object.values(MODES)) {
    outputs.push({
      source: rel,
      path: mode.path(contract),
      rendered: render(template, mode.block, rel, { name: mode.name(contract) }),
    });
  }
}

const workflowSource = "contracts/workflows.md.tmpl";
const workflowTemplate = readFileSync(join(ROOT, workflowSource), "utf8").replace(/\r\n/g, "\n");
for (const mode of Object.values(WORKFLOW_MODES)) {
  outputs.push({
    source: workflowSource,
    path: mode.path,
    rendered: renderWorkflow(workflowTemplate, mode, workflowSource),
  });
}

outputs.push({ source: "the generated skill/agent pairs", path: "principal-agents.json", rendered: renderAgentManifest(outputs) });

for (const { source, path, rendered } of outputs) {
  if (check) {
    let current;
    try {
      current = readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
    } catch {
      drift.push(`${path}: missing — run \`npm run generate\``);
      continue;
    }
    if (current !== rendered) {
      const c = current.split("\n");
      const r = rendered.split("\n");
      // findIndex returns -1 when every committed line matches and the render is simply
      // longer — the common case, a rule appended to a template.
      const first = c.findIndex((line, index) => line !== r[index]);
      const at = first === -1 ? Math.min(c.length, r.length) : first;
      drift.push(
        `${path}: differs from ${source} at line ${at + 1}\n` +
          `    committed: ${JSON.stringify(c[at] ?? "<eof>")}\n` +
          `    generated: ${JSON.stringify(r[at] ?? "<eof>")}`
      );
    }
  } else {
    mkdirSync(dirname(join(ROOT, path)), { recursive: true });
    writeFileSync(join(ROOT, path), rendered);
    written++;
  }
}

if (check) {
  if (drift.length) {
    console.error("✗ generated contracts are out of date:\n");
    for (const d of drift) console.error(`  ${d}\n`);
    console.error(
      `${drift.length} file(s) drifted. Edit contracts/*.md.tmpl — never the generated\n` +
        `file — then run \`npm run generate\` and commit both.`
    );
    process.exit(1);
  }
  console.log(`✓ ${outputs.length} generated contracts match their templates`);
} else {
  console.log(`✓ wrote ${written} file(s) from ${CONTRACTS.length + 1} template(s)`);
}
}
