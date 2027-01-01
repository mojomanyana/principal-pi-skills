import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

// The tag decides the npm label, and nobody can take a release back. So every wrong tag must stop the release before anything is published.
const root = resolve(import.meta.dirname, "../..");
const script = join(root, "scripts/release-tag.mjs");
const workflow = readFileSync(join(root, ".github/workflows/publish.yml"), "utf8").replaceAll("\r\n", "\n");
const named = /node scripts\/release-tag\.mjs "\$GITHUB_REF_NAME" (.+)\)\n/.exec(workflow)?.[1].split(" ") ?? [];

function ask(tag, files) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, tag, ...files], { cwd: root, encoding: "utf8" });
  return { status, label: stdout.trim(), stderr };
}

test("only the whole version of every package gives a label; anything else stops the release", () => {
  const dir = mkdtempSync(join(tmpdir(), "release-tag-"));
  try {
    const packages = (versions) =>
      versions.map((version, i) => {
        const file = join(dir, `${i}.json`);
        writeFileSync(file, JSON.stringify({ name: `p${i}`, version }));
        return file;
      });
    assert.equal(ask("v1.6.0-v4.3", packages(["1.6.0-v4.3", "1.6.0-v4.3"])).label, "principal-v4");
    assert.equal(ask("v1.6.0", packages(["1.6.0", "1.6.0"])).label, "latest");
    const wrong = [
      ["v1.6.0", ["1.6.0-v4.3"]], // the preview, tagged without its suffix: it would reach everybody
      ["v1.6.0-v4.3", ["1.6.0"]],
      ["v1.6.0-v4.2", ["1.6.0-v4.3"]],
      ["v1.6.0-v4.3", ["1.6.0-v4.3", "1.6.0-v4.2"]], // one package was forgotten
      ["v1.6.0", ["1.6.0", "1.6.0-v4.3"]],
      ["1.6.0", ["1.6.0"]],
      ["v1.6.0-rc.1", ["1.6.0-rc.1"]],
      ["v1.6.0-v4.3.1", ["1.6.0-v4.3.1"]],
      ["v1.6.0", []],
      ["", ["1.6.0"]],
    ];
    for (const [tag, versions] of wrong) {
      const { status, label, stderr } = ask(tag, packages(versions));
      assert.deepEqual([status, label], [1, ""], `${tag} for ${versions}`);
      assert.match(stderr, /^Nothing is published: /);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the release asks for the label of all its packages first, and publishes with nothing else", () => {
  const packages = existsSync(join(root, "packages")) ? readdirSync(join(root, "packages")).map((name) => `packages/${name}/package.json`) : [];
  const published = ["package.json", ...packages].filter(
    (file) => existsSync(join(root, file)) && JSON.parse(readFileSync(join(root, file), "utf8")).private !== true,
  );
  assert.deepEqual(named.toSorted(), published.toSorted());
  const lines = workflow.split("\n").filter((line) => line.includes("npm publish"));
  assert.ok(lines.length > 0);
  for (const line of lines) assert.ok(line.endsWith(' --tag "${{ steps.label.outputs.label }}"'), line);
  assert.ok(workflow.indexOf("- id: label\n") < workflow.indexOf("npm publish"));
  assert.match(workflow, /\n {10}label=\$\(node [^\n]+\)\n {10}echo "label=\$label" >> "\$GITHUB_OUTPUT"\n/); // a failure in $(...) stops the step
  const { version } = JSON.parse(readFileSync(join(root, published[0]), "utf8"));
  assert.match(ask(`v${version}`, named).label, /^(?:latest|principal-v4)$/);
});
