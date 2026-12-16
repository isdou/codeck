# Codeck repository guidance

## Goal
Keep Codex responsible for the task and its final result. Codeck is for a specific contribution the user explicitly asks an external executor to make, not a default path for difficult work.

## Delivery and acceptance
- For an explicit Codeck request, use the configured executor the user named. Give it only the context and files needed for the requested result. Return the contribution to Codex, evaluate it against the task's acceptance criteria, and continue the work in scope.
- Keep external work read-only unless the user explicitly authorizes external implementation. Do not substitute a provider, include secrets or unrelated project material, or claim a provider ran if it did not. If the requested executor is unavailable, report the concrete blocker and finish the independent local work.
- For current dispatch, setup, and MCP handoff details, use [the Codeck skill](skills/codeck/SKILL.md). Do not duplicate those steps here.
