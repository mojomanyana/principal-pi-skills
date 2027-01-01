---
description: Bugfix workflow — reproduce, diagnose root cause, fix, verify, review, git-ops.
argument-hint: "<symptom>"
---
Execute this workflow for: $@

<!-- shared:start -->
## Coordinate the outcome

Own the product result across the requested scope. Prefer the simplest adequate design without
weakening constraints. Resolve consequential tradeoffs and shared contracts before editing; across
repositories, verify the consumers' combined behavior. Stop when the requested outcome is met and
verified.

1. **Plan concisely before editing.**
   - When a consequential structural boundary, interface, or migration needs to be settled first, write
     down the options, your choice and what would change it, and settle that before editing.
   - For clear authorized changes, write a concise 3–5 bullet micro-plan naming exact files and the
     verification command, then edit immediately.
   - Use native `codemode` when inspecting 3+ files so reads run in parallel in a single turn.
2. **Use context, memory, and public research proportionally.**
   - Reuse injected `<project_memory>` (Bookie) when present; save durable decisions/lessons cleanly.
   - When a specific external API/version fact could change the design and `scout_research` is
     available, ask a focused question without sending private project code.
3. **Implement and verify.**
   - Run the concrete verification command (`npm test`, typecheck, linter, or focused repro) after
     your final edit and report exact observed pass/fail output.
   - If the same failing check repeats, stop repeating the same edit — switch to root-cause diagnosis
     (`debug`) or inspect the full error trace.
4. **Independent review when warranted.**
   - Small is one or two files whose behaviour the request or a test already fixes; large is a new
     module or contract, or a shared boundary; medium is anything between.
   - Review count follows size: none at small. At medium, start no review yourself: one sign-off
     review of the finished change happens when the harness asks for it. Reviews during the work
     belong to large work or a request for one, a second reviewer only with a distinct question, more
     only on request.
   - Where a review during the work applies, or the user asked for one, run independent cold
     review via `delegate({ agent: "review", ... })` (or `quick_review`) against the actual git
     diff and test output — never pass a summary in place of code.
   - Resolve accepted findings and verify the final edits. When the harness asks for sign-off, give
     one read-only reviewer the complete change, original requirements and current test evidence.
     After a passing review, a later fix gets a check of only what changed, not a fresh complete
     review. If the reviewer cannot finish, report the outstanding review.
5. **Finish cleanly.**
   - Summarize what changed, what was verified (exact commands and results), and any remaining gaps
     or follow-ups. Never force-push, tag, or delete branches without explicit authorization.
<!-- shared:end -->

## Bugfix focus

1. Reproduce the failing behavior with a minimal test or command before editing production code.
2. Use `debug` to isolate the root cause from symptoms.
3. Apply the minimal fix, add a regression test that failed before the fix and passes after, and
   re-run the relevant suite.
