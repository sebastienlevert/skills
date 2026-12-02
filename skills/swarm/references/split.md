# Split across parallel workers

Use a split only for two or more substantial independent units whose parallel
execution saves meaningful elapsed time. Each split adds coordination turns and
duplicated worker exploration; when in doubt, [delegate to one owner](../SKILL.md#delegate-to-one-owner).

## Plan

Scope a few complete outcomes, not one worker per file. Each task has `id`,
`title`, `outcome`, `role`, `dependsOn`, `readPaths`, `writePaths` and `checks`.
IDs are stable slugs; paths are repo-relative Git-style names with a trailing
`/` for an owned directory. No globs, traversal or overlapping writer regions.
Read-only research, review, proof and coordinator tasks have no write paths.
The graph must be acyclic. Keep plan, state, catalog and receipts in the session
artifact directory, outside source checkouts.

```text
node <skill>\scripts\swarm.mjs route <plan.json> [--config <override.json>]
```

`route` reports `split` only when the graph has parallel width within the
configured concurrency and total-agent budget; otherwise it reports `direct`.
It checks capacity, not task size or value; the controller must still justify
parallel execution rather than launch it automatically.

## Dispatch in one wave

Chain `init` and `dispatch` in one shell command, then pass **every** returned
request to the native task tool as parallel **synchronous** calls in a single
response. The controller does no other work while they run.

```text
node <skill>\scripts\swarm.mjs init <state.json> --plan <plan.json> --catalog <models.json> [--config <override.json>]
node <skill>\scripts\swarm.mjs dispatch <state.json> --revision <revision>
```

`dispatch` durably reserves each slot before preparing its isolated sibling
worktree (or detached read-only snapshot) and returns compact `requests`
(task ID, model/effort request, scoped prompt). It never launches agents.
A preparation failure keeps its reservation; recover it or `release` it only
with confirmed-not-started evidence. Never blindly replay a wave.

Split workers commit their owned changes in their own worktree; they run only
their task checks, never the full suite, and do not push or publish.

## Settle in one call

Write the completed native receipts to one JSON array and settle them:

```json
[{ "taskId": "<id>", "agentId": "<native id>", "source": "<host receipt>",
   "status": "completed", "commit": "<worker commit>", "summary": "<compact>",
   "model": "<only if host-reported>", "effort": "<only if host-reported>" }]
```

```text
node <skill>\scripts\swarm.mjs settle <state.json> --revision <revision> --receipts <receipts.json> [--close]
```

`settle` binds, returns and serially integrates each receipt in order: it
verifies every worker commit (including renamed/reverted paths) against owned
write paths, rechecks the canonical branch immediately before cherry-picking,
and stops at the first blocked task. `--close` releases controller ownership
once everything is settled. Dependent tasks become ready only after their
prerequisites integrate; dispatch the next wave the same way.

## Recovery commands

The individual guarded commands remain for recovery: `claim`, `prepare`,
`bind`, `return`, `integrate`, `release`, `reconcile`, `revise`, `pause`,
`status` and `close`. Every mutation needs the exact latest `--revision`.

- A host-reported model or effort that differs from an explicit request blocks
  the task and keeps its slot until execution settles; never silently substitute.
- `pause` stops new dispatch and integration, not running native agents.
- For an owned integration conflict, preserve the cherry-pick checkpoint,
  resolve and validate semantically, then `reconcile` with the clean commit.
  Never reset or discard other work.
- `revise` changes only pending tasks while nothing is in flight, preserving
  accepted contracts and the launch count. A delegated `coordinator` planning
  task counts against the same budget; it is optional for a distinct planning
  question, never a duplicate lead or a way to switch the parent model.
- The ledger rejects an unexpected canonical branch, head or dirty checkout.
  Reconcile outside movement; do not override the guard.
- `close` never deletes branches or worktrees and never merges a PR.
