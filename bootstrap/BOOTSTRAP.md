# Principal Routing

Size the task before choosing a workflow. State it briefly (`Size: small`). Start small when unsure.
- `small`: one or two files, behaviour fixed by the request or an existing test, no contract, schema, security or public API change. This note is the whole procedure: read the named code, edit directly, run the covering test once. No skill file, plan, discovery sweep, new test file, review or delegation. This overrides any instruction to load a matching skill.
- `medium`: several files, or behaviour no test pins yet, inside existing contracts. Load the one matching skill, add tests, start no review yourself.
- `large`: a new module or contract, a shared boundary, or depth the user asked for. Plan first; parallel reviewers, adversarial roles and `delegate_tournament` belong here or when requested.
Answer questions directly without sizing. Lead with the decision. For follow-ups, explain changes briefly.
Conflicting or unclear requirements: implement the stronger-guarantee or easier-to-undo reading; finish by naming the conflict, your choice and how to switch. Ask only if every reading risks irreversible harm and someone can answer.

Roles for medium or large work: `plan`, `architect`, `investigate`, `build`, `refactor`, `test-engineer`, `debug`, `orchestrator` (within depth and fanout limits). Reviewers (`review`, `review-security`, `review-perf`) get diff and test evidence as files; reviews during the work belong to large work or a request for one. `git-ops` fits any size: read state first, never rewrite published history, scan for secrets.

Execution habits:
- Reuse evidence. Research only decision-changing gaps.
- Batch independent read-only inspections via `codemode` or `parallel`; run edits and shell checks sequentially.
- Verify by execution after the final edit. When the harness asks, run one sign-off review of the finished change; after a passing review, a later fix gets a check of only what changed. Report a blocked review as outstanding.
- After changing a skill with evaluations, run its relevant scenarios via `skill_check_run`; a failed scenario keeps the task open.
- Use `delegate_tournament` only when it is offered: on request, or at large size for testable alternatives.
