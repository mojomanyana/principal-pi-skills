import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const html = readFileSync(new URL("../../practice/pages/Teaching-recorder.html", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const script = /<script type="module">([\s\S]*?)<\/script>/.exec(html)[1];

// The page's own script with its real export and import. Only the elements are stand-ins.
function openPage(t) {
  const dir = mkdtempSync(join(tmpdir(), "teaching-recorder-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "page.mjs");
  writeFileSync(file, script);
  const saved = [], blobs = new Map();
  const element = (tag = "div") => ({
    tag, children: [], value: "", textContent: "", style: {},
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    add(option) { this.children.push(option); },
    setAttribute() {}, removeAttribute() {}, scrollIntoView() {}, focus() {}, pause() {}, load() {},
    click() { if (this.tag === "a") saved.push({ name: this.download, blob: blobs.get(this.href) }); else this.onclick?.(); },
  });
  const ids = new Map();
  const byId = (id) => ids.get(id) ?? ids.set(id, element()).get(id);
  const globals = {
    document: { getElementById: byId, createElement: element },
    window: { addEventListener() {}, confirm: () => true, setTimeout() {}, clearInterval() {} },
    Option: class { constructor(label, value) { Object.assign(this, { label, value }); } },
  };
  for (const [name, value] of Object.entries(globals)) {
    globalThis[name] = value;
    t.after(() => { delete globalThis[name]; });
  }
  t.mock.method(URL, "createObjectURL", (blob) => { const url = `blob:${blobs.size}`; blobs.set(url, blob); return url; });
  const find = (node, label) => node.children.flatMap((child) => [...(child.textContent === label ? [child] : []), ...(child.children ? find(child, label) : [])]);
  return import(pathToFileURL(file)).then(() => ({
    byId,
    say: () => byId("message").textContent,
    open: async (field, ...files) => { byId(field).files = files; await byId(field).onchange(); },
    type(field, value) { byId(field).value = value; byId(field).oninput?.(); },
    save(button, area) { (area ? find(byId(area), button)[0] : byId(button)).click(); return saved.pop(); },
    roles(...names) { byId("takes").children.forEach((row, i) => { const menu = row.children.find((child) => child.tag === "select"); menu.value = names[i]; menu.onchange(); }); },
  }));
}

const two = (n) => String(n).padStart(2, "0");
const at = (second) => `00:${two(Math.floor(second / 60))}:${two(second % 60)}.000`;
const captions = new File([`WEBVTT\n\n${Array.from({ length: 2000 }, (_, i) => `${at(i)} --> ${at(i + 1)}\nx`).join("\n\n")}`], "a.vtt");

test("the page's content policy allows its own script", () => {
  assert.ok(html.includes(`script-src 'sha256-${createHash("sha256").update(script).digest("base64")}'`));
});

test("a demonstration with the most moments and the longest texts can be saved and opened again", async (t) => {
  for (const [name, letter] of [["ASCII", "x"], ["three bytes each", "界"], ["escaped", '"']]) await t.test(name, async (t) => {
    const page = await openPage(t);
    page.byId("goal").value = letter.repeat(2000);
    await page.open("captionFile", captions);
    assert.match(page.say(), /2000 need labels/);
    for (let i = 0; i < 2000; i++) {
      page.type("action", "a".repeat(64));
      page.type("target", letter.repeat(2000));
      page.type("intent", letter.repeat(2000));
      page.type("narration", letter.repeat(5000));
      page.byId("next").onclick();
    }
    const { name: file, blob } = page.save("Save annotations", "takes");
    assert.ok(blob.size > 16 * 1024 * 1024);

    const again = await openPage(t);
    await again.open("files", new File([blob], file));
    assert.equal(again.say(), "Examples loaded. Choose one separate validation example.");
    const second = again.save("Save annotations", "takes");
    assert.equal(second.name, file);
    assert.ok(Buffer.from(await second.blob.arrayBuffer()).equals(Buffer.from(await blob.arrayBuffer())), "every moment is the same");
    assert.equal(JSON.parse(await second.blob.text()).markers.length, 2000);
  });
});

test("a full comparison report opens as history, however long the texts in it are", async (t) => {
  const page = await openPage(t);
  const markers = Array.from({ length: 2000 }, (_, i) => ({ atMs: i, action: "open-review", target: "x".repeat(2000), intent: "x".repeat(2000) }));
  const demo = (id) => new File([JSON.stringify({ version: 1, id, goal: "Read", durationMs: 2000, markers })], `${id}.json`);
  await page.open("files", demo("take-1"), demo("take-2"), demo("take-3"));
  page.roles("teach", "teach", "validate");
  page.byId("build").onclick();
  const { blob } = page.save("saveDraft");
  assert.ok(blob.size > 8 * 1024 * 1024);

  const later = await openPage(t);
  await later.open("historyFile", new File([blob], "workflow-draft.json"));
  assert.equal(later.say(), "Review history loaded. Choose fresh validation examples.");
  assert.equal(later.byId("historyCount").textContent, "3 reviewed identities");
});
