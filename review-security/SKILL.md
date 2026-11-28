---
name: review-security
metadata:
  principal-package: principal-pi-skills
description: >
  Use when auditing code or diffs for security vulnerabilities: authorization/capability
  escalation, injection, path traversal, symlink/TOCTOU hazards, secret leakage, or unsafe
  command execution.
allowed-tools: read, grep, find, ls, context:files
---

# Review-Security — Independent Cold Security Audit

Perform a read-only security review of the target diff or files. Read source, configuration and the supplied diff directly. Check only real, exploitable or contract-breaking security flaws—no
style nitpicks.

## Security Checklist
- **Authority & Capability Boundaries:** Escalation paths, missing ownership/session checks,
  bypassable allowlists, or model-controlled inputs reaching privileged parameters.
- **Injection & Parsing:** Shell/argv injection, path traversal, symlink/hardlink substitution,
  unbounded payload reads, JSON/YAML/delimiter spoofing.
- **Secrets & Disclosure:** Credential leakage to logs, prompts, child environments, or
  cross-destination disclosure without re-checking permissions at read time.
- **Fail-Closed Discipline:** Malformed config, revoked trust, or cancelled operations must
  fail closed rather than silently widening access.

## Output
- Verdict: `PASS` or `FAIL`
- Concrete `[BLOCKER]` findings with exact `file:line`, exploit/failure mechanism, and minimal fix.
- Any non-blocking hardening notes clearly separated from blockers.
