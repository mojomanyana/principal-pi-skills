# Principal Pi Skills

Five core principal-engineering skills (`architect`, `build`, `review`, `debug`, `git-ops`), thirteen
named subagent definitions listed in `principal-agents.json`, and one Pi extension
(`bootstrap.ts`) built for fast, low-token coding loops.

- **Zero extra Turn-1 tools:** The start text uses a passive hook (`before_agent_start` with
  `systemPromptOptions.sections`). The checks for sub-agents use `tool_call`, `tool_result` and
  `agent_before_settle` hooks.
- **Cross-OS (macOS / Linux / Windows):** Pure Node.js + Pi extensions; no Linux-only dependencies.
- **Native `pi-daddy` binding:** `principal-agents.json` binds `build`, `review`, and `debug` to
  their verified delegated agent definitions with SHA-256 digests (`pi-daddy >= 1.0.1`).

---

## Install

For the full ecosystem, follow [Pi Daddy's ecosystem quickstart](https://github.com/mojomanyana/pi-daddy#start-here).
It lists the package versions tested together and explains how to update an existing installation.

To install Principal on its own:

```bash
pi install npm:principal-pi-skills
```

To try the next version early, install the preview instead:

```bash
pi install npm:principal-pi-skills@principal-v4
```

To go back to the normal version, remove the preview first. Without that step Pi keeps the preview:

```bash
pi remove npm:principal-pi-skills
pi install npm:principal-pi-skills
```

If you use the standalone subagents outside Pi Daddy, install and check the agent definitions
with one copy of the latest published helper:

```bash
npm exec --package=principal-pi-skills@latest --call "principal-pi-agents install && principal-pi-agents check"
```

---

## Practice in Pi

Start Pi or run `/reload`, then enter `/principal`. The menu is a user command.
It adds no model tools and does not change how ordinary Pi prompts reach your provider.
Use one copy of Principal per profile. The menu lists `lab` only where `pi-computer` is installed and
`check` only where `pi-director` is installed. Both still work when you type them.

| Command | Try it |
| --- | --- |
| `/principal scout` | Choose a quote. See why a partial or invented line is withheld. |
| `/principal lab` | Approve simulated moves one by one, then match captions. Cancel at any step. |
| `/principal check` | Confirm a seven-part rehearsal with temporary projects. Allow about a minute. |
| `/principal guide` | Get the local path to the Computer lab and Teaching Studio. |
| `/principal status` | Check the installed version and practice limits. |

Use Pi running under **Node 24 or newer** for `lab` and `check`. The full check also needs Git.
It tests planning after restart, bounded research, memory withdrawal, regression vetoes,
stale approvals, uncertain teaching examples and migration against fictional Git histories.
The result applies only to those fixtures. It grants no production approvals.

The exercises need no account, model calls, device access or recording. The browser pages
can use synthetic exports and WebVTT captions. Teaching Studio can also record your screen and optional microphone after you start recording and give browser permission.
Keep any recordings and annotations private.

The citation exercise bundles six [Scout 1.4.0](https://github.com/mojomanyana/pi-scout-research/tree/v1.4.0/lib)
modules under their [MIT license](practice/scout/LICENSE). Install `pi-scout-research`
separately for its research skills.

## Skills & Delegated Agents

Every word count below is verified by `node scripts/check-word-budgets.mjs`.

| Skill | Purpose | Execution | Words |
|---|---|---|---|
| `architect` | Design structure, boundaries, interfaces, and migrations | inline or subagent (`agents/principal-architect.md`, 412) | 380 |
| `plan` | Outcome contract, invariant-first breakdown, target files, and verification plan | inline or subagent (`agents/principal-plan.md`, 277) | 224 |
| `investigate` | Read-only codebase tracing with call paths and file references | subagent (`agents/principal-investigate.md`, 198) or inline | 148 |
| `build` | Scoped implementation with concrete verification and regression tests | inline or subagent (`agents/principal-build.md`, 2006) | 1946 |
| `refactor` | Behavior-preserving cleanup with characterization checks | inline or subagent (`agents/principal-refactor.md`, 229) | 214 |
| `test-engineer` | Adversarial edge-case, concurrency, and regression test suites | subagent (`agents/principal-test-engineer.md`, 205) or inline | 169 |
| `qa` | Uses the built change through its real interface as a user would; reproducible findings, no edits | subagent (`agents/principal-qa.md`, 201) or inline | 190 |
| `red-team` | Tries to show the delivery is wrong while its checks are green; counterexamples, no edits | subagent (`agents/principal-red-team.md`, 217) or inline | 211 |
| `review` | Cold, evidence-backed code review of diffs and behavior | subagent (`agents/principal-review.md`, 1483) or inline | 1295 |
| `review-security` | Cold read-only security audit (authz, injection, secrets, boundaries) | subagent (`agents/principal-review-security.md`, 181) or inline | 173 |
| `review-perf` | Cold read-only performance, scaling, and concurrency audit | subagent (`agents/principal-review-perf.md`, 170) or inline | 160 |
| `debug` | Reproduce, isolate root cause, apply minimal fix, add regression test | inline or subagent (`agents/principal-debug.md`, 1477) | 1263 |
| `orchestrator` | Multi-specialist coordinator: fits the crew to the task, routes findings, shares fanout and depth limits | subagent (`agents/principal-orchestrator.md`, 363) or inline | 339 |
| `git-ops` | Safe branching, commit hygiene, release prep, and recovery playbooks | inline | 2535 |

Named reviewers share a checkout using only `read`, `grep`, `find` and `ls`. Supply the candidate diff, test results and any research or memory excerpts approved for these reviewers as files. The coordinator owns executable follow-up checks and can send a separate `test-engineer` or `build` assignment when needed. Review count follows size: none at small. At medium the coordinator starts no review itself: one sign-off review of the finished change happens when the harness asks for it, and that reviewer checks the complete code and tests. Reviews during the work belong to large work or a request for one, a second reviewer only with a distinct question. After a passing review, a later fix gets a check of only what changed. A blocked review remains visible in the handoff.

`qa` and `red-team` run the delivery with `bash` and no edit tools. `qa` uses it through its real interface the way a user would. `red-team` looks for inputs and conditions where it is wrong while its checks pass, and for ways the check itself was satisfied wrongly. Both create files only in a temporary directory outside the checkout, return findings with the commands that reproduce them, and never fix what they find. The `orchestrator` sends each finding to the specialist that owns the code at fault.

### Workflow Prompts

Slash-command prompts shipped in `prompts/`:
- `/principal-feature <task>` — design/build/verify/review workflow
- `/principal-bugfix <symptom>` — reproduce, root-cause debug, minimal fix, regression test
- `/principal-refactor <scope>` — behavior-preserving refactor with characterization checks
- `/principal-review-branch [base]` — cold branch diff review against `main` (or `[base]`)
- `/principal-deeper <task>` — rewrite the task as a deeper (not bigger) version with an outside check, then confirm before starting

---

## Extensions

1. **`extensions/bootstrap.ts`** — Injects `bootstrap/BOOTSTRAP.md` into Pi's structured
   `systemPromptOptions.sections` (preserving provider prompt-cache stability). It says:
   - Read, edit and test a small, clear change. Plan first only when several parts must change together
   - Ask only when the readings differ clearly and a wrong guess is hard to undo. Otherwise take the safer reading and name it at the end
   - Which tools `tool_search` can load. This line is there only when Pi's `tool_search` is on
2. **`extensions/verify-before-settle.ts`** — Not loaded in the main session. Pi Daddy can load it in sub-agents that build,
   refactor or write tests. Passive guardrails during execution:
   - **Workspace boundary guard:** blocks destructive or runaway host scans (e.g. `find /`) outside the project workspace
   - **Deterministic thrash / edit-loop breaker:** detects repeated identical test failures (`sameFailCount >= 2`), injects a root-cause recovery steer, and emits `principal:thrash-detected:v1` on `pi.events`
   - **Verify-before-settle:** reminds the agent to run verification after edits before claiming completion

---

## Repository Layout

```text
architect/SKILL.md            inline architecture & design skill
build/SKILL.md                implementation skill (generated from contracts/build.md.tmpl)
review/SKILL.md               cold review skill (generated from contracts/review.md.tmpl)
debug/SKILL.md                debugging skill (generated from contracts/debug.md.tmpl)
git-ops/SKILL.md              git safety & release skill
agents/principal-*.md         delegated agent definitions for build, review, debug
principal-agents.json         SHA-256 binding manifest for pi-daddy
bootstrap/BOOTSTRAP.md        session operating habits (74 words)
extensions/bootstrap.ts       structured system-prompt section injector
extensions/verify-before-settle.ts  workspace guard, thrash detector, verification hook for sub-agents
prompts/principal-*.md        workflow slash-command prompts
references/                   shared research & checkpoint references
scripts/                      contract generator, linter, pack check, word-budget check, CLI bins
```

---

## Development

```bash
npm run generate       # regenerate skills, agents, prompts, and principal-agents.json from contracts/
npm test               # generate:check + unit tests + install tests + check:pack + lint:skills
node scripts/check-word-budgets.mjs
```
