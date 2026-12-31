import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "../..");

async function loadExtension() {
  const dir = mkdtempSync(join(tmpdir(), "principal-verify-"));
  const mjs = join(dir, "verify-before-settle.mjs");
  writeFileSync(mjs, readFileSync(resolve(root, "extensions/verify-before-settle.ts"), "utf8"));
  const mod = await import(pathToFileURL(mjs).href);
  return { fn: mod.default, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function createHarness(verifyBeforeSettle) {
  const handlers = new Map();
  const pi = {
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(fn);
    },
  };
  verifyBeforeSettle(pi);
  const fire = async (event, payload) => {
    let last;
    for (const fn of handlers.get(event) ?? []) last = await fn(payload);
    return last;
  };
  // Mirrors Pi 1.6 contract: args arrive ONLY on tool_execution_start, never tool_execution_end.
  const runTool = async (id, toolName, args, isError = false, text = "") => {
    await fire("tool_execution_start", { toolCallId: id, toolName, args });
    const content = [{ type: "text", text }];
    await fire("tool_execution_end", { toolCallId: id, toolName, isError, result: { content } });
    return fire("tool_result", { toolCallId: id, toolName, isError, content });
  };
  return { fire, runTool };
}

test("nudges once when files are edited without subsequent passing verification", async () => {
  const { fn, cleanup } = await loadExtension();
  try {
    const { fire, runTool } = createHarness(fn);
    await fire("before_agent_start", {});
    await runTool("c1", "edit", { path: "src/limiter.mjs" }, false);

    const first = await fire("agent_before_settle", { entries: [] });
    assert.equal(first?.continue, true);
    assert.equal(first.entries.length, 1);
    assert.match(first.entries[0].content, /src\/limiter\.mjs/);

    const second = await fire("agent_before_settle", { entries: [] });
    assert.equal(second, undefined);
  } finally {
    cleanup();
  }
});

test("says how much of a long command and of many files the reminder leaves out", async () => {
  const { fn, cleanup } = await loadExtension();
  try {
    const { fire, runTool } = createHarness(fn);
    await fire("before_agent_start", {});
    for (let i = 1; i <= 25; i++) await runTool(`e${i}`, "edit", { path: `src/part${i}.mjs` });
    const files = (await fire("agent_before_settle", { entries: [] })).entries[0].content;
    assert.match(files, /You edited src\/part1\.mjs, .*src\/part20\.mjs and 5 more files after your last passing check/);

    const reminder = async (command) => {
      await fire("before_agent_start", {});
      await runTool("e", "edit", { path: "src/a.mjs" });
      await runTool("c", "bash", { command }, true);
      return (await fire("agent_before_settle", { entries: [] })).entries[0].content;
    };
    const long = `npx vitest run ${"tests/some/long/path.test.mjs ".repeat(20)}--reporter=dot`;
    assert.ok((await reminder(long)).includes(`(${long})`));
    assert.match(await reminder(`npm test -- ${"x".repeat(2000)}`), /\(npm test -- x+ … 1012 more characters\)/);
  } finally {
    cleanup();
  }
});

test("a repair that changes the list of failing checks is not a loop", async () => {
  const { fn, cleanup } = await loadExtension();
  try {
    const { fire, runTool } = createHarness(fn);
    await fire("before_agent_start", {});
    const failing = (...names) => names.map((name) => `FAIL ${name} ${"long title ".repeat(10)}`).join("\n");
    const check = (id, text) => runTool(id, "bash", { command: "npm test" }, true, text);
    assert.equal(await check("t1", failing("a", "b", "c", "d", "e")), undefined);
    assert.equal(await check("t2", failing("a", "b", "c", "e")), undefined);
    assert.equal(await check("t3", failing("a", "b", "c")), undefined);
    assert.match((await check("t4", failing("a", "b", "c"))).content.at(-1).text, /same verification error occurred twice/);
  } finally {
    cleanup();
  }
});

test("the same failure is a loop although each run takes another time", async () => {
  const { fn, cleanup } = await loadExtension();
  try {
    const runs = {
      "node --test": (ms) => `✖ adds (${ms}.3982ms)\n✖ failing tests:\n✖ adds (${ms}.3982ms)\n  AssertionError [ERR_ASSERTION]: 1 == 2`,
      vitest: (ms) => ` ❯ a.test.ts (4 tests | 1 failed) ${ms}ms\n FAIL  a.test.ts > adds\nAssertionError: expected 1 to be 2`,
      jest: (ms) => `FAIL src/a.test.js (5.${ms} s)\nTests:       1 failed, 2 passed, 3 total`,
      pytest: (ms) => `tests/test_a.py:3: AssertionError\nFAILED tests/test_a.py::test_add - assert 1 == 2\n=== 1 failed, 2 passed in 0.${ms}s ===`,
      "cargo test": (ms) => `test tests::add ... FAILED\ntest result: FAILED. 0 passed; 1 failed; finished in 0.${ms}s`,
      "go test": (ms) => `--- FAIL: TestAdd (0.00s)\nFAIL\nFAIL\texample.com/a\t1m0.${ms}s`,
    };
    for (const [name, text] of Object.entries(runs)) {
      const { fire, runTool } = createHarness(fn);
      await fire("before_agent_start", {});
      assert.equal(await runTool("t1", "bash", { command: "npm test" }, true, text(12)), undefined, name);
      const second = await runTool("t2", "bash", { command: "npm test" }, true, text(87));
      assert.match(second?.content.at(-1).text ?? "", /same verification error occurred twice/, name);
    }
  } finally {
    cleanup();
  }
});

test("does not treat ls/cat/echo mentioning 'test' as passing verification", async () => {
  const { fn, cleanup } = await loadExtension();
  try {
    const { fire, runTool } = createHarness(fn);
    await fire("before_agent_start", {});
    await runTool("c1", "edit", { path: "src/limiter.mjs" }, false);
    await new Promise((r) => setTimeout(r, 5));
    await runTool("c2", "bash", { command: "ls test/" }, false);
    await runTool("c3", "bash", { command: "cat test/limiter.test.mjs" }, false);
    await runTool("c4", "bash", { command: "echo check passed" }, false);

    const res = await fire("agent_before_settle", { entries: [] });
    assert.equal(res?.continue, true);
  } finally {
    cleanup();
  }
});

test("treats node -e and python -c verification commands as passing checks", async () => {
  const { fn, cleanup } = await loadExtension();
  try {
    const { fire, runTool } = createHarness(fn);
    await fire("before_agent_start", {});
    await runTool("c1", "write", { path: "fib.js" }, false);
    await new Promise((r) => setTimeout(r, 5));
    await runTool("c2", "bash", { command: 'node -e "console.log(1)"' }, false);
    assert.equal(await fire("agent_before_settle", { entries: [] }), undefined);
  } finally {
    cleanup();
  }
});

// Breaks if VERIFY_CMD_RE stops matching stdin scripts (`node -`, heredocs) or newline-separated commands:
// in the 2026-11-30 benchmark run 9 of 30 sessions verified this way and were still nudged, which cost a
// turn and replaced the final answer with a verification report.
test("treats stdin and heredoc scripts and newline-separated commands as passing checks", async () => {
  const { fn, cleanup } = await loadExtension();
  try {
    for (const command of [
      "node - <<'NODE'\nconst assert = require('node:assert/strict');\nNODE",
      "node <<'EOF'\nconsole.log(1)\nEOF",
      "set -e\nnode - <<'NODE'\nrequire('./a.cjs')\nNODE",
      "python3 - <<'PY'\nassert True\nPY",
    ]) {
      const { fire, runTool } = createHarness(fn);
      await fire("before_agent_start", {});
      await runTool("c1", "edit", { path: "greet.cjs" }, false);
      await new Promise((r) => setTimeout(r, 5));
      await runTool("c2", "bash", { command }, false);
      assert.equal(await fire("agent_before_settle", { entries: [] }), undefined, command);
    }
    const { fire, runTool } = createHarness(fn);
    await fire("before_agent_start", {});
    await runTool("c1", "edit", { path: "greet.cjs" }, false);
    await new Promise((r) => setTimeout(r, 5));
    await runTool("c2", "bash", { command: "node --check greet.cjs" }, false);
    const nudge = await fire("agent_before_settle", { entries: [] });
    assert.equal(nudge?.continue, true, "a syntax check alone is not a passing check");
    // Breaks if the nudge stops asking for the complete final answer (conflicts and choices were lost).
    assert.match(nudge.entries[0].content, /complete final answer again/);
  } finally {
    cleanup();
  }
});

test("preserves Daddy review continuations and terminal blocked decisions", async () => {
  const { fn, cleanup } = await loadExtension();
  try {
    const { fire, runTool } = createHarness(fn);
    for (const [customType, shouldContinue] of [
      ["pi-daddy-cold-review", true],
      ["pi-daddy-final-review", true],
      ["pi-daddy-final-review-blocked", false],
    ]) {
      await fire("before_agent_start", {});
      await runTool("c1", "edit", { path: "src/app.mjs" }, false);
      const res = await fire("agent_before_settle", {
        continue: shouldContinue,
        entries: [{ type: "custom_message", customType, content: "Independent review" }],
      });
      assert.equal(res, undefined, customType);
    }
  } finally {
    cleanup();
  }
});

test("blocks runaway whole-filesystem find / scans via tool_call", async () => {
  const { fn, cleanup } = await loadExtension();
  try {
    const { fire } = createHarness(fn);
    const blocked = await fire("tool_call", { toolName: "bash", input: { command: 'find / -name "*test*"' } });
    assert.equal(blocked?.block, true);
    const allowed = await fire("tool_call", { toolName: "bash", input: { command: 'find . -name "*test*"' } });
    assert.equal(allowed, undefined);
  } finally {
    cleanup();
  }
});

test("a shell filter cannot borrow a slash from quoted text, an argument or another command", async () => {
  const { fn, cleanup } = await loadExtension();
  try {
    const { fire } = createHarness(fn);
    const filters = [
      'events | grep -E "warning|info" | tail -5; events | awk "/kind=blue / { print }" | tail -2',
      'ssh -p 2200 fixture \'events | grep -E "disk|queue"; events | awk "/type=a path=\\/bin\\/files / {print}"\'',
      "sh -c 'logs | grep a | awk \"/size / {print}\"'",
      'echo "x | grep -r sample / "',
      'printf " ; find / -type f "',
      'grep -E "left / right" ./events',
      "rg 'x | grep word / ' ./data",
      'rg --glob "*.txt" "/" .',
      "grep / input.txt",
      "grep -e / ./notes",
      "rg --regexp /",
      "grep alpha /var/log/notes; printf /",
      "grep abc 2>/dev/null | printf /",
      "grep -n token file && cd /",
      "grep pattern --exclude / file",
      "grep word ./file # find /",
      "find . -name /",
      "find ./src -path '/tmp/*'",
      "rg --files ./lib",
      "rg string /tmp",
      "rg 'ab / cd' src | grep -F 'a|b' | awk '/key/ {print}'",
      "grep x < /",
      'ssh fixture "printf / | grep -F /"',
    ];
    for (const command of filters) {
      assert.equal(await fire("tool_call", { toolName: "bash", input: { command } }), undefined, command);
    }
    assert.equal(await fire("tool_call", { toolName: "write", input: { command: "find /" } }), undefined);
  } finally {
    cleanup();
  }
});

test("literal filesystem roots remain blocked in actual scan positions across quoting and pipelines", async () => {
  const { fn, cleanup } = await loadExtension();
  try {
    const { fire } = createHarness(fn);
    const scans = [
      "find /", "find /|head", "find . / -type f", "find -L '/' -name a", 'find "/"', "find //",
      "find /./", "find />out", "/usr/bin/find / -type d", "env LANG=C find /", "true; find /",
      "grep -r token /", "grep --color token /", 'grep -r "alpha beta" "/"', "grep -re needle /",
      "fgrep --fixed-strings a /", "egrep -R -e word -- /", "grep -f patterns /", "rg --files /",
      "rg --hidden -g '*.json' word /", 'rg --regexp="left / right" /', "rg -- / /",
      "rg -e token -- /", "rg -e/ /", "rg -n -C 4 x /", "rg -j2 x //", "rg '' /", "rg / /",
      "rg token / 2>&1 | head", "echo logs | grep -E x /", "printf done\nrg a /", "true&&find /",
      "ssh -o BatchMode=yes fixture 'logs | grep needle / | head'", "ssh fixture 'find /'",
      'bash -lc "rg trigger /"', 'sh -c "find / | head"', "(find /)", "grep foo \\\n /",
    ];
    for (const command of scans) {
      const answer = await fire("tool_call", { toolName: "bash", input: { command } });
      assert.equal(answer?.block, true, command);
      assert.match(answer.reason, /whole-filesystem/);
    }
  } finally {
    cleanup();
  }
});

test("unbuffered Python verification counts only after a successful test", async () => {
  const { fn, cleanup } = await loadExtension();
  try {
    for (const failed of [false, true]) {
      const { fire, runTool } = createHarness(fn);
      await fire("before_agent_start", {});
      await runTool("e", "edit", { path: "label.py" }, false);
      await new Promise((r) => setTimeout(r, 5));
      await runTool("v", "bash", { command: "cd crates && python3 -B -u -m unittest -v test_label" }, failed);
      const result = await fire("agent_before_settle", { entries: [] });
      assert.equal(!!result, failed);
    }
  } finally {
    cleanup();
  }
});

test("does not nudge when an actual test runner passes after the last edit", async () => {
  const { fn, cleanup } = await loadExtension();
  try {
    const { fire, runTool } = createHarness(fn);
    await fire("before_agent_start", {});
    await runTool("c1", "write", { path: "src/app.mjs" }, false);
    await new Promise((r) => setTimeout(r, 5));
    await runTool("c2", "bash", { command: "npm test" }, false);

    const res = await fire("agent_before_settle", { entries: [] });
    assert.equal(res, undefined);
  } finally {
    cleanup();
  }
});
