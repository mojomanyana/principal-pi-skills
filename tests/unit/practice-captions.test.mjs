import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const requiresPractice = { skip: Number(process.versions.node.split(".")[0]) < 24 && "Practice engine needs Node 24" };

function examples(label) {
  return ["one", "two"].map((id) => ({
    version: 1, id, goal: "Check an office task", durationMs: 3000,
    markers: [{ atMs: 1000, ...label }],
  }));
}

test("the offline Teaching Studio allows its current inline module by digest", () => {
  const page = readFileSync(new URL("../../practice/pages/Teaching-recorder.html", import.meta.url), "utf8")
    .replace(/\r\n?/g, "\n");
  const modules = [...page.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)];
  assert.equal(modules.length, 1);
  const digest = createHash("sha256").update(modules[0][1]).digest("base64");
  assert.ok(page.includes("script-src 'sha256-" + digest + "';"));
  assert.match(page, /connect-src 'none'/);
});

test("a status question or a withdrawal cannot suggest publishing a report", requiresPractice, async () => {
  const { trainLabels } = await import("../../practice/engine/experiments/teaching/recorder/captions.mts");
  const { classify } = trainLabels(examples({
    action: "publish-report", target: "weekly report",
    intent: "Publish the weekly report on the team page",
    narration: "Objavi nedeljni izveštaj na stranici tima",
  }));
  assert.equal(classify("Could you publish the weekly report on the team page?")?.action, "publish-report");
  assert.equal(classify("Objavi nedeljni izveštaj na stranici tima")?.action, "publish-report");
  for (const text of [
    "Is the weekly report on the team page?",
    "Remove the weekly report from the team page",
    "Da li je nedeljni izveštaj na stranici tima?",
    "Да ли је недељни извештај на страници тима?",
  ]) {
    assert.equal(classify(text), undefined, text);
  }
});

test("shared words cannot override a changed action or identifier", requiresPractice, async () => {
  const { trainLabels } = await import("../../practice/engine/experiments/teaching/recorder/captions.mts");
  const { classify } = trainLabels(examples({
    action: "review-records", target: "warehouse safety records",
    intent: "Read warehouse safety records for zone B2",
    narration: "Read warehouse safety records for zone B2",
  }));
  assert.equal(classify("Read the warehouse safety records for zone B2")?.action, "review-records");
  assert.equal(classify("Send warehouse safety records for zone B2"), undefined);
  assert.equal(classify("Read warehouse safety records for zone B6"), undefined);
});

