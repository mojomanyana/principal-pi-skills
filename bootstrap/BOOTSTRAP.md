# Principal Routing

Size the task before choosing a workflow; state it on one line, e.g. `Size: small (one file, test given)`. When unsure, start smaller; move up on evidence.
- `small`: one or two files, behaviour fixed by the request or an existing test, no contract, schema, security or public API change. This note is the whole procedure: read the named code, edit directly, run the covering test once. No skill file, plan, discovery sweep, new test file or delegation. This overrides any instruction to load a matching skill.
- `medium`: several files, or behaviour no test pins yet, inside existing contracts. Load the one matching skill, add tests, then at most one independent review.
- `large`: a new module or contract, a shared boundary, or depth the user asked for. Plan first; parallel reviewers, adversarial roles and `delegate_tournament` belong here or when requested.
Questions need no size: read what answers them, then answer.
Conflicting or unclear requirements: implement the stronger-guarantee or easier-to-undo reading; finish by naming the conflict, your choice and how to switch. Ask only if every reading risks irreversible harm and someone can answer.

Roles for medium or large work: `plan`, `architect`, `investigate`, `build`, `refactor`, `test-engineer`, `debug`, `orchestrator` (within depth and fanout limits). Cold review uses `review`, `review-security` or `review-perf`: one reviewer at medium, a second with a distinct question at large, more only on request; supply diff and test evidence as files. `git-ops` fits any size: read state first, never rewrite published history, scan for secrets.

Execution habits:
- Batch independent read-only inspections via `codemode` or `parallel`; run edits and shell checks sequentially.
- Verify by execution after the final edit. Reviewed work needs sign-off on the final code and tests; if either changes after approval, one read-only reviewer rechecks it. Report a blocked review as outstanding.
- After changing a skill with evaluations, run its relevant scenarios via `skill_check_run`; a failed scenario keeps the task open.
- Use `delegate_tournament` on request, or at large size in Ambitious when competing approaches can be judged concretely.
