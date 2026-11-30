import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "../..");

async function loadBootstrap() {
  const dir = mkdtempSync(join(tmpdir(), "principal-boot-"));
  const mjs = join(dir, "bootstrap.mjs");
  const src = readFileSync(resolve(root, "extensions/bootstrap.ts"), "utf8").replace(
    'resolve(dirname(fileURLToPath(import.meta.url)), "..")',
    JSON.stringify(root),
  );
  writeFileSync(mjs, src);
  const mod = await import(pathToFileURL(mjs).href);
  return { fn: mod.default, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function createHarness(bootstrapExtension, commands) {
  const handlers = new Map();
  const pi = {
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(fn);
    },
    getCommands: () => commands,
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
    assert.match(opts.sections.principal_routing, /Enabled Principal skills: build, review\./);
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

// Breaks if bootstrap/BOOTSTRAP.md drops the sizing rule or sends small edits back through a skill
// file, a plan or delegation (the 2026-11-30 benchmark: a one-line fix first read build/SKILL.md).
test("bootstrap sizes the task first and keeps the small path self-sufficient", () => {
  const text = readFileSync(resolve(root, "bootstrap/BOOTSTRAP.md"), "utf8");
  const sizing = text.indexOf("Size the task before choosing a workflow");
  assert.ok(sizing >= 0 && sizing < text.indexOf("Roles for medium or large work"), "sizing precedes roles");
  assert.match(text, /`Size: small/);
  const small = text.split("\n").find((line) => line.startsWith("- `small`:"));
  assert.ok(small, "small size has its own rule");
  assert.match(small, /This note is the whole procedure/);
  assert.match(small, /run the covering test once/);
  assert.match(small, /No skill file, plan, discovery sweep, new test file or delegation\./);
  assert.match(text, /- `medium`:.*at most one independent review/);
  assert.match(text, /- `large`:.*`delegate_tournament` belong here or when requested/);
  assert.match(text, /`delegate_tournament` on request, or at large size/);
  // The same three definitions appear in pi-daddy's src/kernel/work-mode.ts, whose Ambitious hook bounds delegation
  // by the stated size; change both together.
  for (const definition of [
    "`small`: one or two files, behaviour fixed by the request or an existing test, no contract, schema, security or public API change",
    "`medium`: several files, or behaviour no test pins yet, inside existing contracts",
    "`large`: a new module or contract, a shared boundary, or depth the user asked for",
  ])
    assert.ok(text.includes(definition), `bootstrap defines ${definition.split(":")[0]}`);
});
