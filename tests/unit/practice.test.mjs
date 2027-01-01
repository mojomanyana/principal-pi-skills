import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPractice } from "../../practice/menu.mjs";
import { loadBootstrap } from "./load-bootstrap.mjs";

async function exercise(command, responses = []) {
  const log = [];
  const ui = {
    select: async (_, options) => options[responses.shift()],
    confirm: async () => responses.shift(),
    notify: (message, level) => { log.push({ message, level }); },
  };
  await openPractice(command, { ui });
  return log;
}

const read = (path) => readFileSync(new URL(`../../practice/${path}`, import.meta.url), "utf8");
const readEngine = () => ["workflow", "captions"].map((name) => read(`engine/experiments/teaching/recorder/${name}.mts`)).join("\n");

test("practice menu cancels cleanly, identifies its scope and locates the guide", async () => {
  assert.deepEqual(await exercise(""), []);
  assert.match((await exercise("status"))[0].message, /fictional inputs/);
  assert.equal((await exercise("unknown"))[0].level, "warning");
  const file = (await exercise("guide"))[0].message.split("\n").at(-1);
  assert.ok(existsSync(file));
});

test("the menu leaves out exercises for packages that are not installed", async (t) => {
  const shown = async missing => {
    let list;
    await openPractice("", { ui: { select: async (_, options) => { list = options; } }, missing });
    return list.map(line => line.split(" ")[0]);
  };
  assert.deepEqual(await shown(), ["Scout", "Computer", "Director", "Guide", "Status", "Exit"]);
  assert.deepEqual(await shown(["lab", "check"]), ["Scout", "Guide", "Status", "Exit"]);
  const { fn: bootstrapExtension, cleanup } = await loadBootstrap();
  t.after(cleanup);
  let handler;
  const pi = commands => ({ on() {}, getCommands: () => commands.map(command => typeof command === "string" ? { name: command } : command),
    registerCommand(_, command) { handler = command.handler; } });
  const menu = async commands => {
    let list;
    bootstrapExtension(pi(commands));
    await handler("", { ui: { select: async (_, options) => { list = options; } } });
    return list.map(line => line.split(" ")[0]);
  };
  assert.deepEqual(await menu(["director", "computer-review"]), ["Scout", "Computer", "Director", "Guide", "Status", "Exit"]);
  assert.deepEqual(await menu(["last"]), ["Scout", "Guide", "Status", "Exit"]);
  // Director 0.3 has no command of that name. Its package counts, wherever it lies; its commands may also come from another one.
  const base = mkdtempSync(join(tmpdir(), "practice-menu-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const last = name => {
    mkdirSync(join(base, name, "principal-lite"), { recursive: true });
    writeFileSync(join(base, name, "package.json"), JSON.stringify({ name }));
    return { name: "last", source: "extension", sourceInfo: { path: join(base, name, "principal-lite", "index.js") } };
  };
  assert.deepEqual(await menu([last("pi-director")]), ["Scout", "Director", "Guide", "Status", "Exit"]);
  for (const command of [last("principal-lite"), { name: "last", source: "extension", sourceInfo: { path: "<inline:last>" } }])
    assert.deepEqual(await menu([command]), ["Scout", "Guide", "Status", "Exit"]);
});

test("Scout accepts the source line and withholds invented or partial quotes", async () => {
  assert.match((await exercise("", [0, 1]))[0].message, /Exact match on line 2/);
  for (const i of [0, 2])
    assert.match((await exercise("scout", [i]))[0].message, /Citation withheld/);
  assert.match((await exercise("scout"))[0].message, /cancelled/);
});

test("a second request cannot replace an outstanding choice", async () => {
  const ui = { select: async () => {
    assert.equal((await exercise("status"))[0].level, "warning");
    return "Exit";
  }};
  await openPractice("", { ui });
  assert.equal((await exercise("status"))[0].level, "info");
});

test("practice respects cancellation and requires each simulated approval", async () => {
  if (Number(process.versions.node.split(".")[0]) < 24) {
    for (const cmd of ["lab", "check"])
      assert.match((await exercise(cmd))[0].message, /Node 24/);
    return;
  }
  assert.match((await exercise("check", [false]))[0].message, /cancelled/);
  assert.match((await exercise("lab", [true, false]))[0].message, /Stopped at review/);
  assert.match((await exercise("lab", [true, true, true, false]))[0].message, /No captions/);
  assert.match((await exercise("lab", [true, true, true, true]))[0].message, /Three captions matched/);
});

test("a text that is too long for the recorder is refused with the length it may have, on the page as well", async (t) => {
  if (Number(process.versions.node.split(".")[0]) < 24) return t.skip("the engine is TypeScript");
  const { parseDemo, compareBranches } = await import("../../practice/engine/experiments/teaching/recorder/workflow.mts");
  const { captionDraft } = await import("../../practice/engine/experiments/teaching/recorder/captions.mts");
  const page = read("pages/Teaching-recorder.html");
  const demo = (mark = {}, more = {}) => ({ version: 1, id: "take-1", goal: "Read", durationMs: 9, markers: [{ atMs: 1, action: "open-review", target: "Review", intent: "Read it", ...mark }], ...more });
  assert.equal(parseDemo(demo({ narration: "n".repeat(5000) })).id, "take-1");
  for (const [refused, said] of [[() => parseDemo(demo({ intent: "i".repeat(2001) })), "Target and intent may have up to 2,000 characters, narration up to 5,000."],
    [() => parseDemo(demo({ narration: "n".repeat(5001) })), "Target and intent may have up to 2,000 characters, narration up to 5,000."],
    [() => parseDemo(demo({}, { goal: "g".repeat(2001) })), "A goal may have up to 2,000 characters."],
    [() => captionDraft([{ start: 0, end: 1, text: "Read" }], "caption-" + "a".repeat(32), "g".repeat(2001), []), "A goal may have up to 2,000 characters."],
    [() => compareBranches("q".repeat(2001), [], []), "A question may have up to 2,000 characters."]]) {
    assert.throws(refused, ({ message }) => message.endsWith(said));
    assert.ok(page.split(said).length === readEngine().split(said).length, said);
  }
});

test("the recorder page and its engine take texts of the same length, and no field cuts what is pasted", () => {
  const page = read("pages/Teaching-recorder.html"), engine = readEngine();
  const limits = (text) => [...new Set(text.match(/maxAnnotations=\d+|captionLimit=[\d*]+|validText\([\w.]+,\d+\)|(?:text|goal)\.length>\d+/g))].sort();
  assert.deepEqual(limits(page), limits(engine));
  assert.match(page, /validText\(m\.narration,5000\)/);
  // Only an action is a short name.
  assert.deepEqual([...page.matchAll(/<input id="(\w+)"[^>]*maxlength/g)].map(([, id]) => id), ["action"]);
});
