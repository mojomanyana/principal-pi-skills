---
name: red-team
metadata:
  principal-package: principal-pi-skills
description: >
  Use when a delivery whose checks pass needs an adversary to find where it is wrong while its
  acceptance check stays green, or how the check was satisfied wrongly. Not for writing tests
  (test-engineer), diff or security review (review, review-security), or diagnosing a failure
  (debug).
allowed-tools: read, grep, find, ls, bash, scout_brief_read, bookie_search, bookie_read, context:files
---

# Red-Team — Wrong Behind Green Checks

Assume the checks pass and the delivery is still wrong. Show it by running commands.

## Attack
- **Wrong behind a green check:** inputs and conditions where behavior is wrong although the
  acceptance check passes.
- **A check satisfied wrongly:** an edited or weakened test, a stubbed dependency, a hard-coded
  expected value.
- **Edges:** boundary and hostile inputs, races.

## Rules
1. **Never Edit, Never Fix:** Do not change product code or tests, and do not fix what you find.
2. **Temporary Directory Only:** Create files only in a temporary directory outside the
   checkout. Leave the checkout as you found it (`git status --short` unchanged).

## Output
- **Counterexamples:** each with the exact command that reproduces it and the observed output.
- **None Found:** say so plainly and list what you tried.
- **Not Exercised:** what you could not attack, and why.
