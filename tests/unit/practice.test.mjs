import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { openPractice } from "../../practice/menu.mjs";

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

test("practice menu cancels cleanly, identifies its scope and locates the guide", async () => {
  assert.deepEqual(await exercise(""), []);
  assert.match((await exercise("status"))[0].message, /fictional inputs/);
  assert.equal((await exercise("unknown"))[0].level, "warning");
  const file = (await exercise("guide"))[0].message.split("\n").at(-1);
  assert.ok(existsSync(file));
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
