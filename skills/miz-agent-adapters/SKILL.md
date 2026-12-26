---
name: miz-agent-adapters
description: "Provide narrow, version-aware adapters for OpenCode, optional Codex/Claude Planner or Reviewer roles, and the DeepSeek Harness role."
---

# Coding-agent CLI adapters

## Purpose
Provide narrow, version-aware adapters for OpenCode, optional Codex and Claude Planner/Reviewer roles, and the DeepSeek Harness Planner/Reviewer role.

## Workflow
Detect executable/version read-only; verify documented CLI contract; pass argv arrays; minimize environment; capture output/exit; enforce timeout/cancel; normalize results.

## Security constraints
Zinjira/OpenCode implements. Codex and Claude can act as Planner (spec-only, max once) or Reviewer (diff-only). DeepSeek Harness is also a Planner/Reviewer role and never replaces Zinjira execution. Never install/update/repair auth or shims without approval.

## Deliverables
Adapter interfaces, capability report and normalized execution result.

## Verification
Argument escaping, timeout, cancellation, missing binary, exit handling, parsing and redaction tests.

## Completion
Report inspected/changed files, exact tests and results, blockers, and residual risks. Distinguish design intent from implemented and verified behavior.
