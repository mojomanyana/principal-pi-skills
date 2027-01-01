/**
 * Which npm label a release gets. The workflow's own publish line runs here with `--dry-run`, against a registry on
 * this computer that writes down every request, so nothing can be published.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");

/** The publish line of the workflow with the label that the release asks for before (see release-tag.test.mjs). */
function publishLine(gitTag, manifest) {
  const lines = [...readFileSync(resolve(root, ".github/workflows/publish.yml"), "utf8").matchAll(/^ +- run: (npm publish .*?)\r?$/gm)];
  assert.equal(lines.length, 1, "one publish line");
  const label = execFileSync(process.execPath, [resolve(root, "scripts/release-tag.mjs"), gitTag, manifest], { encoding: "utf8" }).trim();
  return lines[0][1].replace("${{ steps.label.outputs.label }}", label);
}

/** What npm says about a version when nothing is sent, and the kinds of request the registry got. */
async function dryRun(version) {
  const dir = mkdtempSync(join(tmpdir(), "principal-publish-"));
  const asked = [];
  const registry = createServer((request, response) => {
    asked.push(request.method);
    response.writeHead(404, { "content-type": "application/json" }).end("{}");
  }).listen(0, "127.0.0.1");
  try {
    await once(registry, "listening");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ ...JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")), version }));
    writeFileSync(join(dir, "empty.npmrc"), "");
    // No access key and no sign-in of the release job gets this far, and no proxy stands before a registry on this computer.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:npm_|node_auth|actions_|github_|gitlab|ci$|https?_proxy$)/i.test(name)));
    Object.assign(env, { npm_config_userconfig: join(dir, "empty.npmrc"), npm_config_cache: join(dir, "cache"), npm_config_update_notifier: "false" });
    const npm = spawn(`${publishLine(`v${version}`, join(dir, "package.json"))} --dry-run --registry http://127.0.0.1:${registry.address().port}/`, { cwd: dir, env, shell: true, windowsHide: true });
    let said = "";
    for (const stream of [npm.stdout, npm.stderr]) stream.on("data", (text) => (said += text));
    const [code] = await once(npm, "close");
    return { code, said, asked };
  } finally {
    registry.close();
    registry.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

// Breaks if a preview would reach everybody: without a label npm refuses such a version, and `latest` is what
// `pi install` and `pi update` give to people who never asked for a preview.
test("a preview version goes to the label principal-v4, every other version to latest", async () => {
  for (const [version, label] of [["7.7.0-v4.1", "principal-v4"], ["7.7.0", "latest"]]) {
    const { code, said, asked } = await dryRun(version);
    assert.equal(code, 0, said);
    assert.match(said, new RegExp(`Publishing to http://127\\.0\\.0\\.1:\\d+/? with tag ${label} and public access \\(dry-run\\)`), version);
    assert.deepEqual(asked.filter((method) => method !== "GET"), [], "nothing was sent");
  }
});
