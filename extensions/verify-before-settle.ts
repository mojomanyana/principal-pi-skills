// Passive Verify-Before-Settle + Workspace Boundary Guard + Thrash Loop Breaker.
// Zero model-facing tools, zero Turn-1 token overhead, zero schema refusals.
// Captures args in tool_execution_start (Pi 1.6 omits args from tool_execution_end),
// blocks runaway whole-filesystem scans (`find /`, `rg ... /`), detects identical failing test
// thrash loops, and requests at most one verification pass if edits are unverified (skipping
// when pi-daddy-cold-review already requested a continuation on the same settle boundary).

const VERIFY_CMD_RE =
  /(?:^|[;&|\n(]\s*)(?:(?:npx|pnpm|yarn|bun)\s+(?:test|vitest|jest|mocha|tsc|eslint|biome|check|run\s+(?:test|check|lint|typecheck|build))\b|npm\s+(?:test|run\s+(?:test|check|lint|typecheck|build))\b|node\s+(?:--test\b|-e\b|--eval\b|--input-type=\S+|-(?=\s|$)|<<|[\w./-]+\.(?:c|m)?js\b)|python3?\s+(?:(?:(?:-B|-u)\s+){0,2}-m\s+(?:pytest|unittest)\b|-c\b|-(?=\s|$)|<<|[\w./-]+\.py\b)|(?:bash|sh)\s+[\w./-]*test[\w./-]*|(?:vitest|jest|mocha|pytest|tsc|eslint|biome)\b|(?:cargo|go)\s+(?:test|check|vet)\b)/i;

// Recognize literal root operands. Never interpolate, expand, or execute input.
// A pattern, a quoted filter and a path in the next pipeline stage are different
// arguments. This guard catches accidental scans, it is not a shell sandbox.
const ROOT_PATH = /^\/+(?:\.?\.(?:\/+|$))*$/;
const SEARCH_VALUES = new Set([
  "--after-context", "--before-context", "--context", "--color", "--colour", "--binary-files",
  "--devices", "--directories", "--exclude", "--exclude-dir", "--exclude-from", "--include",
  "--group-separator", "--label", "--max-count", "--glob", "--iglob", "--ignore-file", "--type",
  "--type-not", "--type-add", "--type-clear", "--threads", "--encoding", "--engine", "--max-depth",
  "--max-filesize", "--max-columns", "--path-separator", "--pre", "--pre-glob", "--replace", "--sort",
  "--sortr", "--colors", "--dfa-size-limit", "--regex-size-limit", "--field-match-separator",
  "--field-context-separator", "--hostname-bin", "--hyperlink-format",
]);

function searchRoot(name, args) {
  let pattern = false, options = true;
  const takesValue = name === "rg" ? "ABCEMTdefgjmrt" : "ABCDdefm";
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (options && arg === "--") { options = false; continue; }
    if (options && arg.startsWith("--")) {
      const key = arg.split("=", 1)[0];
      if (name === "rg" && key === "--files") pattern = true;
      if (name !== "rg" && (key === "--color" || key === "--colour")) continue;
      const source = key === "--regexp" || key === "--file";
      if (source) pattern = true;
      if ((source || SEARCH_VALUES.has(key)) && !arg.includes("=")) i++;
      continue;
    }
    if (options && arg.startsWith("-") && arg !== "-") {
      for (let j = 1; j < arg.length; j++) {
        const flag = arg[j];
        if (!takesValue.includes(flag)) continue;
        if (flag === "f" || flag === "e") pattern = true;
        if (j === arg.length - 1) i++;
        break;
      }
      continue;
    }
    if (pattern && ROOT_PATH.test(arg)) return true;
    pattern = true;
  }
  return false;
}

function scansRoot(words, depth) {
  let i = 0;
  while (i < words.length && (/^[A-Za-z_]\w*=/.test(words[i]) ||
    ["!", "if", "then", "else", "do", "{", "command", "exec", "env", "sudo", "time"].includes(words[i]))) i++;
  if (i >= words.length) return false;
  const name = words[i++].split("/").pop();
  if (name === "find") {
    for (; i < words.length; i++) {
      const arg = words[i];
      if (arg === "-D") { i++; continue; }
      if (/^(?:-[HLP]|-O\d+|--)$/.test(arg)) continue;
      if (arg.startsWith("-") || arg === "!") break; // the expression begins here
      if (ROOT_PATH.test(arg)) return true;
    }
    return false;
  }
  if (["grep", "egrep", "fgrep", "rg"].includes(name)) return searchRoot(name, words.slice(i));
  if (depth >= 4) return false;
  // Only inspect strings passed to an actual shell or to a remote shell.
  if (["sh", "bash", "dash", "zsh", "ksh"].includes(name)) {
    while (words[i]?.startsWith("-")) {
      if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(words[i++])) return wholeFilesystemScan(words[i] ?? "", depth + 1);
    }
  }
  if (name === "ssh") {
    while (words[i]?.startsWith("-")) {
      const opt = words[i++];
      if (opt === "--") break;
      if (/^-[BbcDEeFIiJLlmOopQRSWw]$/.test(opt)) i++;
    }
    return wholeFilesystemScan(words.slice(i + 1).join(" "), depth + 1);
  }
  return false;
}

function wholeFilesystemScan(command, depth = 0) {
  if (!command.includes("/") || !/(?:find|grep|rg)/.test(command)) return false;
  const words = [];
  let quote = "", word = "", started = false, redirect = false;
  function finishWord() {
    if (started && !redirect) words.push(word);
    if (started) redirect = false;
    word = "";
    started = false;
  }
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "\\" && quote !== "'" && i + 1 < command.length) {
      const escaped = command[++i];
      if (escaped === "\n") continue;
      if (quote === '"' && !'\\$"'.includes(escaped)) word += "\\";
      word += escaped;
      started = true;
    } else if (quote) {
      if (c === quote) quote = "";
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      started = true;
    } else if (c === "#" && !started) {
      const end = command.indexOf("\n", i);
      if (end < 0) break;
      i = end - 1;
    } else if (c === "<" || c === ">") {
      if (/^\d+$/.test(word)) started = false;
      finishWord();
      while ("<>&|".includes(command[i + 1] ?? " ")) i++;
      redirect = true;
    } else if (";|&()\n".includes(c)) {
      finishWord();
      if (scansRoot(words, depth)) return true;
      words.length = 0;
      redirect = false;
    } else if (/\s/.test(c)) {
      finishWord();
    } else {
      word += c;
      started = true;
    }
  }
  finishWord();
  return scansRoot(words, depth);
}

// A test runner says how long its own run took, and the same failure takes another time in each run.
// These are the lines on which it says so. A time anywhere else, in an assertion or in the name of a
// test, is part of the failure.
const RUN_TIMES = [
  /^([✖✔▶﹣⚠] .*) \(\d+(?:\.\d+)?ms\)(?=$| # )/, // node --test
  /^([❯✓] .*\(\d+ tests?\b[^)]*\)) \d+ms$/, // vitest, a file
  /^([×✓] .*) \d+ms(?: \(re(?:try|peat) x\d+\))*$/, // vitest, a test
  /^((?:FAIL|PASS) .*\.\w+) \(\d+(?:\.\d+)? m?s\)$/, // jest, a file
  /^([✕×✓√] .*) \(\d+(?:\.\d+)? m?s\)$/, // jest, a test
  /^(?:=+ )?(\d+ (?:failed|passed|skipped|deselected|xfailed|xpassed|warnings?|errors?)\b(?:, \d+ \w+)*) in \d+\.\d+s\b.*$/, // pytest
  /^(--- (?:FAIL|PASS|SKIP): .*) \(\d+\.\d+s\)$/, // go test, a test
  /^((?:FAIL|ok *)\t\S+)\t\d+\.\d+s(?=$|\t)/, // go test, a package
  /^(test result: .*); finished in \d+\.\d+s$/, // cargo test
];

function withoutRunTime(line) {
  const time = RUN_TIMES.find((re) => re.test(line));
  return time ? line.replace(time, "$1") : line;
}

function extractErrorSignature(result) {
  const blocks = Array.isArray(result?.content) ? result.content : [];
  const text = blocks
    .filter((b) => b?.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
  const lines = text
    .replace(/\x1b\[[\d;]*m/g, "") // colors
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /(?:AssertionError|Error:|FAIL|✖|not ok\b|TypeError|RangeError|SyntaxError)/i.test(l));
  return lines.map(withoutRunTime).join(" | ");
}

function shortened(text, max) {
  // Never half of an emoji
  const start = text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
  return text.length <= max ? text : `${start} … ${text.length - start.length} more characters`;
}

export default function verifyBeforeSettleExtension(pi) {
  let pendingArgs = new Map();
  let editedFiles = new Set();
  let lastEditTs = 0;
  let lastVerifyPassTs = 0;
  let lastVerifyFailCmd = null;
  let lastFailSig = "";
  let sameFailCount = 0;
  let consecutiveEditFails = 0;
  let nudgesUsed = 0;
  const MAX_NUDGES = 1;

  const resetTurn = () => {
    pendingArgs = new Map();
    editedFiles = new Set();
    lastEditTs = 0;
    lastVerifyPassTs = 0;
    lastVerifyFailCmd = null;
    lastFailSig = "";
    sameFailCount = 0;
    consecutiveEditFails = 0;
    nudgesUsed = 0;
  };

  pi.on("session_start", resetTurn);
  pi.on("before_agent_start", resetTurn);

  // Inspect only Bash requests, before any command runs.
  pi.on("tool_call", (event) => {
    if (event?.toolName !== "bash") return;
    const cmd = String(event?.input?.command ?? "");
    if (wholeFilesystemScan(cmd)) {
      return {
        block: true,
        reason:
          "Blocked whole-filesystem scan targeting '/'. Stay inside the current workspace directory (use '.' instead of '/').",
      };
    }
  });

  pi.on("tool_execution_start", (event) => {
    if (!event?.toolCallId) return;
    pendingArgs.set(event.toolCallId, event.args ?? {});
  });

  pi.on("tool_execution_end", (event) => {
    if (!event) return;
    const args = event.toolCallId ? pendingArgs.get(event.toolCallId) : undefined;
    if (event.toolCallId) pendingArgs.delete(event.toolCallId);

    const name = event.toolName;
    if (name === "edit" || name === "edit-diff" || name === "write") {
      if (!event.isError) {
        consecutiveEditFails = 0;
        const path = args?.path;
        if (typeof path === "string" && path.trim()) editedFiles.add(path.trim());
        else editedFiles.add("(modified file)");
        lastEditTs = Date.now();
      } else if (name === "edit" || name === "edit-diff") {
        consecutiveEditFails++;
      }
      return;
    }
    if (name === "bash") {
      const cmd = String(args?.command ?? "").trim();
      if (!VERIFY_CMD_RE.test(cmd)) return;
      if (!event.isError) {
        lastVerifyPassTs = Date.now();
        lastVerifyFailCmd = null;
        lastFailSig = "";
        sameFailCount = 0;
      } else {
        lastVerifyFailCmd = shortened(cmd, 1000);
        const sig = extractErrorSignature(event.result);
        if (sig && sig === lastFailSig) {
          sameFailCount++;
          if (sameFailCount >= 2) {
            try {
              pi.events?.emit("principal:thrash-detected:v1", {
                version: 1,
                signature: shortened(sig, 1000),
                count: sameFailCount,
                command: lastVerifyFailCmd,
                editedFiles: [...editedFiles],
              });
            } catch {
              /* Escalation listener is optional. */
            }
          }
        } else {
          lastFailSig = sig;
          sameFailCount = sig ? 1 : 0;
        }
      }
    }
  });

  // Deterministic Thrash & Edit-Loop Breaker: append concise recovery hint to repeated failures.
  // Pi sends tool_result before tool_execution_end, so what is counted here are the calls before this one.
  pi.on("tool_result", (event) => {
    if (!event?.isError) return;
    if (event.toolName === "edit" && consecutiveEditFails >= 1) {
      return {
        content: [
          ...(Array.isArray(event.content) ? event.content : []),
          {
            type: "text",
            text: "\n[Harness edit-loop hint]: `edit` failed twice in a row. Read the exact file lines or use `write` to replace a small file cleanly instead of retrying the same edit.",
          },
        ],
      };
    }
    if (event.toolName === "bash" && lastFailSig && VERIFY_CMD_RE.test(String(event.input?.command ?? "").trim()) &&
      extractErrorSignature(event) === lastFailSig) {
      return {
        content: [
          ...(Array.isArray(event.content) ? event.content : []),
          {
            type: "text",
            text: "\n[Harness loop detector]: The same verification error occurred twice in a row. Stop rewriting identical logic — check whether your test assertion itself has a bug, or call quick_review({ role: 'review' }) on both the implementation and test file.",
          },
        ],
      };
    }
  });

  pi.on("agent_before_settle", (event) => {
    // Preserve Daddy's review continuation or its terminal blocked decision on this boundary.
    const reviewBoundary = ["pi-daddy-cold-review", "pi-daddy-final-review", "pi-daddy-final-review-blocked"];
    if (Array.isArray(event?.entries) && event.entries.some((e) => reviewBoundary.includes(e?.customType))) {
      return;
    }
    if (nudgesUsed >= MAX_NUDGES) return;
    if (editedFiles.size === 0 || lastEditTs === 0) return;
    if (lastVerifyPassTs >= lastEditTs && !lastVerifyFailCmd) return;

    nudgesUsed++;
    const files = [...editedFiles];
    const fileList = files.slice(0, 20).join(", ") + (files.length > 20 ? ` and ${files.length - 20} more files` : "");
    const reason = lastVerifyFailCmd
      ? `Your last verification command failed (${lastVerifyFailCmd}). Fix the issue and re-verify before finishing, then give your complete final answer again.`
      : `You edited ${fileList} after your last passing check. Run the relevant tests or executable verification (including edge cases) and confirm they pass before concluding. Then give your complete final answer again: what changed, any requirement conflict and the choice you made.`;

    return {
      entries: [
        ...(Array.isArray(event?.entries) ? event.entries : []),
        {
          type: "custom_message",
          customType: "principal-verify-before-settle",
          content: reason,
          display: false,
        },
      ],
      continue: true,
    };
  });
}
