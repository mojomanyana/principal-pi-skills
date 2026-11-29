/**
 * Tests for the agent installer.
 *
 * Everything here runs against a temporary PI_CODING_AGENT_DIR. That is not merely tidiness:
 * this tool writes into the user's home directory, so a test that got the target wrong would
 * modify the developer's real agents while printing green. The last test asserts the real
 * home was never touched.
 *
 * Run with `node --test tests/install/*.test.mjs`.
 */

import test, { mock } from "node:test";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, symlinkSync, rmSync, lstatSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { run, agentsDir, sources, plan } from "../../scripts/install-agents.mjs";

const ROOT_AGENTS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "agents");

// Track exactly what we create and delete exactly that. A prefix glob would be shorter and
// wrong: `node --test` runs test FILES concurrently, so a broad `rm /tmp/ppa-*` reaches into
// a sibling suite's working directory mid-run. It did, once.
const created = [];
const fresh = () => {
  const base = mkdtempSync(join(tmpdir(), "ppa-agents-"));
  created.push(base);
  return { env: { PI_CODING_AGENT_DIR: join(base, "agent") }, dir: join(base, "agent", "agents"), base };
};
const ls = (d) => (existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".md")).sort() : []);
const quiet = (fn) => {
  // The installer reports to the console by design; tests assert on exit codes and the
  // filesystem, so keep the output out of the test log.
  const [log, err] = [console.log, console.error];
  console.log = console.error = () => {};
  try {
    return fn();
  } finally {
    console.log = log;
    console.error = err;
  }
};

test("agentsDir honours PI_CODING_AGENT_DIR, falling back to ~/.pi/agent", () => {
  assert.equal(agentsDir({ PI_CODING_AGENT_DIR: "/x/agent" }, "/home/u"), join("/x/agent", "agents"));
  assert.equal(agentsDir({}, "/home/u"), join("/home/u", ".pi", "agent", "agents"));
});

const EXPECTED_AGENTS = [
  "principal-architect.md",
  "principal-build.md",
  "principal-debug.md",
  "principal-investigate.md",
  "principal-orchestrator.md",
  "principal-plan.md",
  "principal-qa.md",
  "principal-red-team.md",
  "principal-refactor.md",
  "principal-review-perf.md",
  "principal-review-security.md",
  "principal-review.md",
  "principal-test-engineer.md",
];

test("install writes only principal-* by default", () => {
  const { env, dir } = fresh();
  assert.equal(quiet(() => run(["install"], env)), 0);
  const files = ls(dir);
  assert.deepEqual(files, EXPECTED_AGENTS);
});

test("installed named reviewers can inspect a shared checkout with a read-only grant", () => {
  const { env, dir } = fresh();
  assert.equal(quiet(() => run(["install"], env)), 0);
  const fileTools = ["find", "grep", "ls", "read"];
  const field = (text, key) => text.match(new RegExp(`^${key}: (.+)$`, "m"))[1].split(", ").sort();
  for (const role of ["review", "review-security", "review-perf"]) {
    const agent = readFileSync(join(dir, `principal-${role}.md`), "utf8");
    const skill = readFileSync(join(ROOT_AGENTS, "..", role, "SKILL.md"), "utf8");
    assert.deepEqual(field(agent, "tools"), fileTools, role);
    assert.deepEqual(field(agent, "allowed-tools"), ["context:files", ...fileTools], role);
    assert.deepEqual(field(skill, "allowed-tools"), ["context:files", ...fileTools], role);
  }
});

test("installed agents are real files, not symlinks into the checkout", () => {
  const { env, dir } = fresh();
  quiet(() => run(["install"], env));
  const content = readFileSync(join(dir, "principal-build.md"), "utf8");
  assert.match(content, /^name: principal-build$/m);
  // A symlink would break silently if the checkout moved, and pi would report an unknown
  // agent rather than a broken link — the failure mode of the previously documented
  // `ln -sf "$(pwd)"/agents/*.md` install.
  assert.ok(!lstatSync(join(dir, "principal-build.md")).isSymbolicLink());
});

test("install is idempotent", () => {
  const { env, dir } = fresh();
  quiet(() => run(["install"], env));
  const before = readFileSync(join(dir, "principal-build.md"), "utf8");
  assert.equal(quiet(() => run(["install"], env)), 0);
  assert.equal(readFileSync(join(dir, "principal-build.md"), "utf8"), before);
});

test("a fresh install checks as current and a Windows read-only target is detected", () => {
  const { env, dir } = fresh();
  assert.equal(quiet(() => run(["install"], env)), 0);
  assert.equal(quiet(() => run(["check"], env)), 0);
  if (process.platform === "win32") {
    const target = join(dir, "principal-build.md");
    fs.chmodSync(target, 0o444);
    try {
      assert.equal(quiet(() => run(["check"], env)), 1);
      assert.equal(quiet(() => run(["install"], env)), 1);
      assert.equal(fs.statSync(target).mode & 0o200, 0);
    } finally { fs.chmodSync(target, 0o644); }
  }
});

test("refuses to overwrite a file it does not own, and writes nothing at all", () => {
  const { env, dir } = fresh();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "principal-build.md"), "someone else's agent\n");

  assert.equal(quiet(() => run(["install"], env)), 1, "must exit non-zero on refusal");
  assert.equal(readFileSync(join(dir, "principal-build.md"), "utf8"), "someone else's agent\n");
  // Refusal is all-or-nothing: a partial install would leave the user half-migrated with
  // no clear way back.
  assert.deepEqual(ls(dir), ["principal-build.md"], "no other agent should have been written");
});

test("--force cannot overwrite a foreign file", () => {
  const { env, dir } = fresh();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "principal-build.md"), "someone else's agent\n");
  assert.equal(quiet(() => run(["install", "--force"], env)), 1);
  assert.equal(readFileSync(join(dir, "principal-build.md"), "utf8"), "someone else's agent\n");
  assert.deepEqual(ls(dir), ["principal-build.md"]);
});

test("refuses to write through a symlink", () => {
  const { env, dir } = fresh();
  mkdirSync(dir, { recursive: true });
  const victim = join(dir, "..", "victim.md");
  writeFileSync(victim, "untouched\n");
  symlinkSync(victim, join(dir, "principal-build.md"));

  assert.equal(quiet(() => run(["install"], env)), 1);
  assert.equal(readFileSync(victim, "utf8"), "untouched\n", "must not write through the link");
});

test("--force cannot replace a symlink or dangling symlink", () => {
  for (const dangling of [false, true]) {
    const { env, dir, base } = fresh();
    mkdirSync(dir, { recursive: true });
    const victim = join(base, "important.txt");
    if (!dangling) writeFileSync(victim, "IMPORTANT USER FILE\n");
    symlinkSync(victim, join(dir, "principal-build.md"));
    assert.equal(quiet(() => run(["install", "--force"], env)), 1);
    assert.ok(lstatSync(join(dir, "principal-build.md")).isSymbolicLink());
    assert.deepEqual(ls(dir), ["principal-build.md"]);
    if (!dangling) assert.equal(readFileSync(victim, "utf8"), "IMPORTANT USER FILE\n");
    else assert.ok(!existsSync(victim));
  }
});
test("check reports missing, stale, and satisfied states distinctly", () => {
  const { env, dir } = fresh();
  assert.equal(quiet(() => run(["check"], env)), 1, "missing directory is not satisfied");

  quiet(() => run(["install"], env));
  assert.equal(quiet(() => run(["check"], env)), 0);

  writeFileSync(join(dir, "principal-build.md"), "locally edited\n");
  assert.equal(quiet(() => run(["check"], env)), 1, "an edited agent is drift");
});

test("uninstall removes what it installed", () => {
  const { env, dir } = fresh();
  quiet(() => run(["install"], env));
  assert.equal(quiet(() => run(["uninstall"], env)), 0);
  assert.deepEqual(ls(dir), []);
});

test("uninstall keeps files the user edited, and forgets the ones it removed", () => {
  const { env, dir } = fresh();
  quiet(() => run(["install"], env));
  writeFileSync(join(dir, "principal-build.md"), "my own edits\n");

  quiet(() => run(["uninstall"], env));
  assert.deepEqual(ls(dir), ["principal-build.md"], "an edited agent belongs to the user now");
  assert.equal(readFileSync(join(dir, "principal-build.md"), "utf8"), "my own edits\n");

  // A second uninstall must not resurrect claims on the files already removed.
  assert.equal(quiet(() => run(["uninstall"], env)), 0);
  assert.deepEqual(ls(dir), ["principal-build.md"]);
});

test("install refuses identical unowned files without implicit adoption or later uninstall", () => {
  for (const force of [[], ["--force"]]) {
    const { env, dir } = fresh();
    mkdirSync(dir, { recursive: true });
    for (const f of sources()) writeFileSync(join(dir, f), readFileSync(join(ROOT_AGENTS, f)));
    assert.equal(quiet(() => run(["install", ...force], env)), 1);
    assert.ok(!existsSync(join(dir, ".principal-pi-skills.json")));
    assert.equal(quiet(() => run(["uninstall"], env)), 0);
    assert.deepEqual(ls(dir), sources());
  }
});
test("uninstall never touches an unrelated agent", () => {
  const { env, dir } = fresh();
  quiet(() => run(["install"], env));
  writeFileSync(join(dir, "someone-elses.md"), "not ours\n");
  quiet(() => run(["uninstall"], env));
  assert.deepEqual(ls(dir), ["someone-elses.md"]);
});

test("unknown flags and commands are usage errors, not silent no-ops", () => {
  const { env } = fresh();
  assert.equal(quiet(() => run(["install", "--yolo"], env)), 2);
  assert.equal(quiet(() => run(["frobnicate"], env)), 2);
  assert.equal(quiet(() => run([], env)), 2);
});

test("every source agent is namespaced", () => {
  assert.deepEqual(sources(), EXPECTED_AGENTS);
});

test("the developer's real agents directory was never touched", () => {
  // The whole suite ran against temp dirs. If any test resolved the default path instead,
  // this is where it shows up — and it must not depend on the real directory existing.
  const real = agentsDir({}, homedir());
  const stamp = existsSync(real) ? readdirSync(real).sort().join(",") : "<absent>";
  assert.equal(stamp, globalThis.__realAgentsBefore ?? stamp);
});

globalThis.__realAgentsBefore = (() => {
  const real = agentsDir({}, homedir());
  return existsSync(real) ? readdirSync(real).sort().join(",") : "<absent>";
})();

test.after(() => {
  for (const d of created) rmSync(d, { recursive: true, force: true });
});

const MANIFEST = ".principal-pi-skills.json";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const ownedManifest = (files) => JSON.stringify({ package: "principal-pi-skills", files });
const image = (dir) => Object.fromEntries(readdirSync(dir).sort().map((name) => {
  const path = join(dir, name);
  const st = lstatSync(path);
  return [name, { type: st.mode, mtime: st.mtimeMs, bytes: st.isFile() ? readFileSync(path).toString("hex") : null }];
}));

// Ownership metadata is authority: every row must be valid before the first mutation.
test("invalid and duplicate manifest metadata refuses every command without writes", () => {
  const h = hash("owned\n");
  const invalid = [
    "{", "null", "[]", "{}",
    JSON.stringify({ package: "foreign", files: { "principal-build.md": h } }),
    JSON.stringify({ package: "principal-pi-skills", files: [], extra: true }),
    JSON.stringify({ package: "principal-pi-skills", files: {}, extra: true }),
    ownedManifest({ "principal-build.md": 1 }),
    ownedManifest({ "principal-build.md": "not-a-sha256" }),
    ownedManifest({ "principal-build.md": h, "../outside.md": h }),
    ownedManifest({ "principal-build.md": h, "/absolute.md": h }),
    ownedManifest({ "principal-build.md": h, "C:\\outside.md": h }),
    ownedManifest({ "principal-build.md": h, "sub\\principal-build.md": h }),
    ownedManifest({ "principal-build.md": h, "foreign.md": h }),
    `{"package":"principal-pi-skills","package":"principal-pi-skills","files":{}}`,
    `{"package":"principal-pi-skills","files":{"principal-build.md":"${h}","principal-bu\\u0069ld.md":"${h}"}}`,
    `{"package":"principal-pi-skills","files":{}}${" ".repeat(65536)}`,
  ];
  for (const metadata of invalid) for (const command of [["install"], ["install", "--force"], ["adopt"], ["check"], ["uninstall"]]) {
    const { env, dir, base } = fresh();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "principal-build.md"), "owned\n");
    writeFileSync(join(base, "outside.md"), "owned\n");
    writeFileSync(join(dir, MANIFEST), metadata);
    const before = image(dir);
    assert.equal(quiet(() => run(command, env)), 1, `${command}: ${metadata.slice(0, 150)}`);
    assert.deepEqual(image(dir), before, "late invalid metadata must not follow earlier writes/removals");
    assert.equal(readFileSync(join(base, "outside.md"), "utf8"), "owned\n");
  }
});

test("ordinary owned files update, but edits remain protected even with --force", () => {
  const { env, dir } = fresh();
  quiet(() => run(["install"], env));
  const file = "principal-build.md";
  writeFileSync(join(dir, file), "old installed version\n");
  const manifest = JSON.parse(readFileSync(join(dir, MANIFEST), "utf8"));
  manifest.files[file] = hash("old installed version\n");
  writeFileSync(join(dir, MANIFEST), JSON.stringify(manifest));
  assert.equal(quiet(() => run(["install"], env)), 0);
  assert.equal(readFileSync(join(dir, file), "utf8"), readFileSync(join(ROOT_AGENTS, file), "utf8"));
  writeFileSync(join(dir, file), "user edits\n");
  const before = image(dir);
  assert.equal(quiet(() => run(["install", "--force"], env)), 1);
  assert.deepEqual(image(dir), before);
});

test("all owned target types and manifest type are validated before uninstall", () => {
  // On native Windows, Git Bash `mkfifo` creates an ordinary MSYS2 file rather than a kernel FIFO;
  // symlink and directory validation still runs on Windows, and FIFO runs on POSIX.
  const kinds = process.platform === "win32" ? ["symlink", "directory"] : ["symlink", "directory", "fifo"];
  for (const location of ["principal-review.md", MANIFEST]) for (const kind of kinds) {
    const { env, dir, base } = fresh();
    quiet(() => run(["install"], env));
    const target = join(dir, location);
    const saved = readFileSync(target);
    rmSync(target);
    if (kind === "symlink") {
      const outside = join(base, "outside");
      writeFileSync(outside, saved);
      symlinkSync(outside, target);
    } else if (kind === "directory") mkdirSync(target);
    else execFileSync("mkfifo", [target]);
    const before = image(dir);
    // Execute out-of-process: reading a FIFO must refuse, never hang the test runner.
    for (const cmd of ["install", "adopt", "check", "uninstall"]) {
      const result = spawnSync(process.execPath, [join(ROOT_AGENTS, "..", "scripts", "install-agents.mjs"), cmd], {
        env: { ...process.env, ...env }, encoding: "utf8", timeout: 3000,
      });
      assert.equal(result.error, undefined, `${cmd} ${location} ${kind} must not block`);
      assert.equal(result.status, 1);
      assert.deepEqual(image(dir), before);
    }
  }
});

test("symlinked destination ancestors resolve to a canonical owned installation", () => {
  const { env, base } = fresh();
  const outside = join(base, "outside");
  mkdirSync(outside);
  symlinkSync(outside, env.PI_CODING_AGENT_DIR);
  assert.equal(quiet(() => run(["install"], env)), 0);
  assert.deepEqual(ls(join(outside, "agents")), sources());
  assert.equal(quiet(() => run(["check"], env)), 0);
  assert.equal(quiet(() => run(["uninstall"], env)), 0);
  assert.deepEqual(readdirSync(join(outside, "agents")), []);
});

test("source and requested-name validation precede target directory creation", () => {
  const { env, dir, base } = fresh();
  const root = join(base, "package");
  mkdirSync(join(root, "agents"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "principal-pi-skills" }));
  for (const file of sources()) writeFileSync(join(root, "agents", file), readFileSync(join(ROOT_AGENTS, file)));
  for (const wanted of [["principal-build.md", "../outside.md"], ["principal-build.md", "principal-build.md"]]) {
    assert.throws(() => plan(dir, wanted, root));
    assert.ok(!existsSync(dir));
  }
  rmSync(join(root, "agents", "principal-review.md"));
  symlinkSync(join(ROOT_AGENTS, "principal-review.md"), join(root, "agents", "principal-review.md"));
  assert.equal(quiet(() => run(["install"], env, { root })), 1);
  assert.ok(!existsSync(env.PI_CODING_AGENT_DIR));
});

test("a filesystem write failure reports partial effects and does not claim rollback", () => {
  const { env, dir } = fresh();
  const original = fs.writeFileSync;
  const errors = [];
  const writeMock = mock.method(fs, "writeFileSync", (path, value, ...args) => {
    if (String(value).includes("name: principal-debug\n")) throw Object.assign(new Error("injected write failure"), { code: "EIO" });
    return original(path, value, ...args);
  });
  const errorMock = mock.method(console, "error", (...args) => errors.push(args.join(" ")));
  const logMock = mock.method(console, "log", () => {});
  try {
    assert.equal(run(["install"], env), 1);
    assert.ok(existsSync(join(dir, "principal-build.md")));
    assert.ok(!existsSync(join(dir, MANIFEST)));
    assert.match(errors.join("\n"), /partial/i);
    assert.match(errors.join("\n"), /principal-build\.md/);
    assert.doesNotMatch(errors.join("\n"), /nothing was written/i);
  } finally {
    writeMock.mock.restore(); errorMock.mock.restore(); logMock.mock.restore();
  }
});
test("legacy aliases with valid ownership remain readable and uninstallable", () => {
  const { env, dir } = fresh();
  quiet(() => run(["install"], env));
  const manifest = JSON.parse(readFileSync(join(dir, MANIFEST), "utf8"));
  for (const name of ["debug.md", "plan.md", "review.md"]) {
    writeFileSync(join(dir, name), `legacy ${name}\n`);
    manifest.files[name] = hash(`legacy ${name}\n`);
  }
  writeFileSync(join(dir, MANIFEST), JSON.stringify(manifest));
  assert.equal(quiet(() => run(["install"], env)), 0, "upgrade preserves supported historical ownership");
  assert.equal(quiet(() => run(["check"], env)), 1, "retired aliases cannot produce a misleading current result");
  assert.equal(quiet(() => run(["uninstall"], env)), 0);
  assert.deepEqual(readdirSync(dir), []);
});

test("unreadable metadata is a refusal, not an absent installation", () => {
  const { env, dir } = fresh();
  quiet(() => run(["install"], env));
  const before = image(dir);
  const open = fs.openSync;
  const stub = mock.method(fs, "openSync", (path, ...args) => {
    if (path === join(dir, MANIFEST)) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    return open(path, ...args);
  });
  try {
    for (const cmd of ["install", "adopt", "check", "uninstall"]) assert.equal(quiet(() => run([cmd], env)), 1);
  } finally { stub.mock.restore(); }
  assert.deepEqual(image(dir), before);
});

test("a partial uninstall reports completed removals and retains metadata for inspection", () => {
  const { env, dir } = fresh();
  quiet(() => run(["install"], env));
  const unlink = fs.unlinkSync;
  const errors = [];
  const stub = mock.method(fs, "unlinkSync", (path) => {
    if (path === join(dir, "principal-debug.md")) throw Object.assign(new Error("injected unlink failure"), { code: "EIO" });
    return unlink(path);
  });
  const errorStub = mock.method(console, "error", (...args) => errors.push(args.join(" ")));
  try {
    assert.equal(run(["uninstall"], env), 1);
    assert.ok(!existsSync(join(dir, "principal-build.md")));
    assert.ok(existsSync(join(dir, "principal-debug.md")));
    assert.ok(existsSync(join(dir, MANIFEST)));
    assert.match(errors.join("\n"), /Partial effects.*principal-build\.md/s);
    assert.doesNotMatch(errors.join("\n"), /nothing was written/i);
  } finally { stub.mock.restore(); errorStub.mock.restore(); }
  assert.equal(quiet(() => run(["uninstall"], env)), 0, "missing already-removed owned files permit a deliberate retry");
});

test("retargeting the user directory alias cannot redirect an anchored install", () => {
  const { env, base } = fresh();
  const first = join(base, "first"), second = join(base, "second");
  mkdirSync(first); mkdirSync(second);
  symlinkSync(first, env.PI_CODING_AGENT_DIR);
  const mkdir = fs.mkdirSync;
  const stub = mock.method(fs, "mkdirSync", (path, ...args) => {
    fs.unlinkSync(env.PI_CODING_AGENT_DIR);
    symlinkSync(second, env.PI_CODING_AGENT_DIR);
    return mkdir(path, ...args);
  });
  try { assert.equal(quiet(() => run(["install"], env)), 0); }
  finally { stub.mock.restore(); }
  assert.deepEqual(ls(join(first, "agents")), sources());
  assert.deepEqual(readdirSync(second), [], "writes stay at the original canonical directory");
});

test("symlinked source ancestors work but dangling destination anchors refuse", () => {
  const { env, base } = fresh();
  const alias = join(base, "source-alias");
  symlinkSync(join(ROOT_AGENTS, ".."), alias);
  assert.equal(quiet(() => run(["install"], env, { root: alias })), 0);
  const dangling = join(base, "dangling");
  symlinkSync(join(base, "missing"), dangling);
  assert.equal(quiet(() => run(["install"], { PI_CODING_AGENT_DIR: dangling })), 1);
  assert.ok(!existsSync(join(base, "missing")));
});

test("installed and repaired POSIX agent modes are 0644 while ownership metadata stays 0600", { skip: process.platform === "win32" }, () => {
  const { env, dir } = fresh();
  const mask = process.umask(0o077);
  try {
    assert.equal(quiet(() => run(["install"], env)), 0);
    for (const file of sources()) assert.equal(lstatSync(join(dir, file)).mode & 0o777, 0o644);
    assert.equal(lstatSync(join(dir, MANIFEST)).mode & 0o777, 0o600);
    fs.chmodSync(join(dir, "principal-build.md"), 0o600);
    assert.equal(quiet(() => run(["check"], env)), 1);
    assert.equal(quiet(() => run(["install"], env)), 0);
    assert.equal(lstatSync(join(dir, "principal-build.md")).mode & 0o777, 0o644);
  } finally { process.umask(mask); }
});

test("explicit adopt recovers only a complete current installation with absent manifest", () => {
  const { env, dir } = fresh();
  quiet(() => run(["install"], env));
  rmSync(join(dir, MANIFEST));
  for (const file of sources()) fs.chmodSync(join(dir, file), 0o600);
  writeFileSync(join(dir, "unrelated.md"), "not Principal");
  const before = image(dir);
  assert.equal(quiet(() => run(["install"], env)), 1, "install never silently adopts");
  assert.equal(quiet(() => run(["adopt"], env)), 0);
  const after = image(dir); delete after[MANIFEST];
  assert.deepEqual(after, before, "adoption changes only absent metadata, not agent bytes or modes");
  assert.equal(quiet(() => run(["check"], env)), process.platform === "win32" ? 0 : 1, "adopt preserves the host's permissions");
  assert.equal(quiet(() => run(["install"], env)), 0, "owned current files can now repair their modes");
  assert.equal(quiet(() => run(["check"], env)), 0);
  assert.equal(quiet(() => run(["uninstall"], env)), 0);
  assert.deepEqual(readdirSync(dir), ["unrelated.md"]);
});

test("adopt refuses recorded, modified, partial and linked installations without writes", () => {
  for (const kind of ["recorded", "modified", "partial", "linked"]) {
    const { env, dir, base } = fresh();
    quiet(() => run(["install"], env));
    if (kind !== "recorded") rmSync(join(dir, MANIFEST));
    const target = join(dir, "principal-build.md");
    if (kind === "modified") writeFileSync(target, "user changes");
    if (kind === "partial") rmSync(target);
    if (kind === "linked") {
      const outside = join(base, "outside.md");
      writeFileSync(outside, readFileSync(target)); rmSync(target); symlinkSync(outside, target);
    }
    const before = image(dir);
    assert.equal(quiet(() => run(["adopt"], env)), 1, kind);
    assert.deepEqual(image(dir), before);
  }
});
