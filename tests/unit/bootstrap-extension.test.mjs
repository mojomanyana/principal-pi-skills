import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadBootstrap } from "./load-bootstrap.mjs";

const root = resolve(import.meta.dirname, "../..");

function createHarness(bootstrapExtension, commands, activeTools) {
  const handlers = new Map();
  const pi = {
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(fn);
    },
    getCommands: () => commands,
    ...(activeTools ? { getActiveTools: () => activeTools } : {}),
    events: { on: () => () => {} },
  };
  bootstrapExtension(pi);
  return { handlers };
}

test("bootstrap injects principal_routing into systemPromptOptions.sections without any context hook", async () => {
  const { fn, cleanup } = await loadBootstrap();
  try {
    const { handlers } = createHarness(fn, [
      { name: "skill:build", source: "skill", sourceInfo: { path: resolve(root, "build", "SKILL.md") } },
      { name: "skill:review", source: "skill", sourceInfo: { path: resolve(root, "review", "SKILL.md") } },
    ]);
    assert.equal(handlers.has("context"), false, "must not splice user messages in context hook");
    const before = handlers.get("before_agent_start") ?? [];
    assert.equal(before.length, 1);

    const opts = { sections: {} };
    await before[0]({ systemPromptOptions: opts }, {});
    assert.equal(typeof opts.sections.principal_routing, "string");
    // Pi lists the skills the model may load itself; a second list costs tokens and names hidden ones.
    assert.doesNotMatch(opts.sections.principal_routing, /Enabled Principal skills/);
    assert.doesNotMatch(opts.sections.principal_routing, /principal_delivery|jev_advice/);
  } finally {
    cleanup();
  }
});

test("bootstrap does not inject when no Principal skills are selected", async () => {
  const { fn, cleanup } = await loadBootstrap();
  try {
    const { handlers } = createHarness(fn, [
      { name: "skill:other", source: "skill", sourceInfo: { path: "/tmp/other/SKILL.md" } },
    ]);
    const opts = { sections: {} };
    await handlers.get("before_agent_start")[0]({ systemPromptOptions: opts }, {});
    assert.equal(opts.sections.principal_routing, undefined);
  } finally {
    cleanup();
  }
});

// Breaks if the routing text promises tools by search in a session where that search does not exist (it is off by
// default in Pi), or names one the search cannot load: skill_check_run is a direct tool, tool_search finds deferred ones.
test("tools found by search are mentioned only when tool_search is on", async () => {
  const { fn, cleanup } = await loadBootstrap();
  try {
    const commands = [{ name: "skill:review", source: "skill", sourceInfo: { path: resolve(root, "review", "SKILL.md") } }];
    const routing = async (activeTools) => {
      const opts = { sections: {} };
      await createHarness(fn, commands, activeTools).handlers.get("before_agent_start")[0]({ systemPromptOptions: opts }, {});
      return opts.sections.principal_routing;
    };
    const on = await routing(["read", "bash", "tool_search"]);
    assert.match(on, /tool_search/);
    assert.deepEqual([...on.matchAll(/`(\w+)`/g)].map((m) => m[1]), ["tool_search", "delegate", "scout_research", "bookie_read"]);
    // Breaks if the model is sent to a tool that Director hides: with its `subagent` there is one way to a sub-agent.
    const led = await routing(["read", "bash", "tool_search", "steps", "subagent"]);
    assert.deepEqual([...led.matchAll(/`(\w+)`/g)].map((m) => m[1]), ["tool_search", "scout_research", "bookie_read"]);
    assert.doesNotMatch(led, /delegate|sub-agent/);
    for (const tools of [["read", "bash"], undefined]) {
      const off = await routing(tools);
      assert.doesNotMatch(off, /tool_search|delegate|scout_research/);
      assert.match(off, /^- Small, clear change/);
      assert.ok(on.startsWith(off), "the rest of the text is the same");
    }
  } finally {
    cleanup();
  }
});

// Breaks if the text sent with every request grows again, or starts to ask for a ritual before small work: a size
// line, a skill file, a plan or a review. (It was 340 words; every one is paid on each request and read by small models.)
test("the routing text is short and sends small work straight to the edit", () => {
  const text = readFileSync(resolve(root, "bootstrap/BOOTSTRAP.md"), "utf8");
  assert.ok(text.split(/\s+/).length < 110, `${text.split(/\s+/).length} words`);
  const [small] = text.split("\n");
  assert.match(small, /^- Small, clear change: read the code involved, edit, run the test that covers it\./);
  assert.match(small, /Plan first only when several parts must change together/);
  assert.doesNotMatch(text, /Size:|SKILL|review/i);
});

// Breaks if a skill can no longer start by itself, or if one of the less common ones takes more than one sentence of the
// start text again: every request pays for that text. What a skill is not for stands in the skill itself.
test("every skill can start by itself, and the less common ones take one sentence each", async () => {
  const { SKILLS } = await import("../../scripts/lint-skills.mjs");
  const { loadSkillDescriptions } = await import("../../scripts/skill-descriptions.mjs");
  for (const name of SKILLS)
    assert.doesNotMatch(readFileSync(resolve(root, name, "SKILL.md"), "utf8"), /^disable-model-invocation:/m, name);
  const short = loadSkillDescriptions(root, ["architect", "build", "git-ops", "test-engineer", "refactor", "qa", "red-team"]);
  for (const { name, description } of short) assert.match(description, /^Use [^.]+\.$/, name);
  for (const name of ["build", "git-ops", "qa", "red-team"])
    assert.match(readFileSync(resolve(root, name, "SKILL.md"), "utf8"), /\n---\n[\s\S]*\bNot for [^.]*\(debug\)/, name);
  // No code stops a commit that holds an access key, so this sentence has to ask for the look.
  assert.match(short.find(({ name }) => name === "git-ops").description, /; scan for secrets before a commit\.$/);
});

// Breaks if the hook that forced a further turn after edits is loaded again: it asked for a check after documentation
// changes and after checks it did not recognise, and replaced the final answer.
test("only the routing extension is loaded", () => {
  const { pi } = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  assert.deepEqual(pi.extensions, ["./extensions/bootstrap.ts"]);
});

// The routing corpus keeps small fixes as no-skill probes, so a model run would catch a skill triggering on them.
test("small fixes stay no-skill probes in the routing corpus", () => {
  const adversarial = JSON.parse(readFileSync(resolve(root, "evals/adversarial-triggers.json"), "utf8"));
  const smallFixes = adversarial.filter((item) => ["none-11", "none-12", "none-13", "none-14"].includes(item.id));
  assert.equal(smallFixes.length, 4);
  for (const item of smallFixes) assert.equal(item.intended, "NO_SKILL", item.id);
});
