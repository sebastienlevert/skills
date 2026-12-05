---
name: factory
description: >
  Coordinate a finite ordered list of issues sequentially, with one end-to-end
  executor per feature: Flight Deck sessions when its plugin is available,
  regular subagents otherwise. Default to one issue and draft delivery; --ship
  delegates the post-implementation lifecycle to Ship, and --merge implies
  --ship --merge for policy-gated issue-to-merge delivery. Preserve legacy
  --mode draft|ready|merge. Finish each selected endpoint before starting the
  next issue; pause on blockers or queued merges. No parallel issue workers,
  self-approval, policy bypass or unbounded queue.
---

# Software delivery factory

Factory owns **issue scope, order, endpoint, limits and recovery**, not another
implementation/review/merge framework. The parent orchestrates; one child
executor per issue runs the existing owning skills through the selected endpoint.
Do not implement features in the parent, copy owner procedures, launch another
CLI, or fan out a fleet. An invocation with a verified executor binding follows
the [executor contract](references/executor-contract.md), not another batch.

## Input and authority

```text
/factory owner/repo
/factory owner/repo#123 --mode ready
/factory owner/repo#123 --ship
/factory owner/repo#123 --merge
/factory owner/repo#123 owner/repo#124 owner/repo#125 --ship
/factory owner/repo#123 owner/repo#124 --ship --merge
/factory owner/repo#123 owner/repo#124 --mode merge
/factory resume <batch-id>
/factory status <batch-id>
/factory stop <batch-id>
```

These are skill-request options, not executable CLI commands. Resolve the exact
repository, ordered issue references, selected endpoint and explicit finite limits.
A repository-only request selects **one issue by default**, through triage in the
authorized backlog scope. An explicit list authorizes exactly that finite list,
not an account-wide or continually refilled queue.

Before any writes, resolve every reference to its canonical issue in the same
explicit repository, deduplicate aliases while preserving the first occurrence
and supplied order, and verify state/scope/access. Reject empty, ambiguous or
mixed-repository lists, unknown options, and lists exceeding an explicit limit;
do not silently truncate or reorder them. A closed or already-delivered issue
needs reconciliation, not automatic reopening or a duplicate implementation.
Triage assesses eligibility and blockers; it cannot substitute a different issue
for one explicitly selected by the user.

### Normalize modes before execution

| Request | Effective endpoint and post-implementation owner |
|---|---|
| No flags, or `--mode draft` without `--ship` | Existing Factory review/repair/readiness path; verified draft delivery, no readying, approval or merge. |
| `--mode ready` without `--ship` | Existing Factory path, then `pr` ready mode; no native approval or merge. |
| `--ship` or `--ship --mode draft` | Draft endpoint via `ship --approval off`; review/proof and intentional inactive draft handoff, no readying or merge. |
| `--ship --mode ready` | Ready endpoint via `ship --ready --approval off`; no merge. |
| `--merge`, `--ship --merge`, or legacy `--mode merge` | Merge endpoint via `ship --merge`; conditional readying, proof, eligible approval and normal guarded merge/required queue. |

**`--merge` implies `--ship --merge`.** Legacy `--mode merge` has the same
authority and route. An explicit non-merge mode combined with `--merge` is a
conflict: reject it before implementation rather than silently widening authority.
`--ship` alone never implies ready or merge. Default to **at most five correction
cycles per issue**; honor explicit finite limits and retain consumed cycles on
resume and across a Ship handoff.
One cycle is a coherent correction batch followed by its affected verification;
count unsuccessful batches too, and share the remaining count with every owner.
The initial implementation and review-only passes do not consume correction
cycles. Scoped review-driven improvements and their re-reviews are expected work:
continue through cycles three to five when needed, but stop as soon as the
selected endpoint is satisfied. Do not spend the remaining budget on unrelated
polish. Ship's separate safeguard for consecutive unsuccessful attempts at the
same root cause still applies; it does not cap productive review-driven fixes.

Plan-only/dry-run requests describe the canonical list, effective mode, owner
route, executor backend and limits without writes, child creation, issue creation
or schedules. A request to implement these Factory options is not an invocation
of their merge authority.

An actual Factory start authorizes one scoped child executor for the current
issue, including two-way coordination and the selected owner chain. It does not
authorize parallel issues, extra executors per lifecycle phase, permission
answers, or an unrelated worker. Editing this skill is not a Factory start.

An actual Factory merge-mode start supplies conditional consent only for the PR
that completes each authorized issue. Bind the original user request, canonical
issue, exact task PR, verified actor, current revisions and policy to each Ship
child. Comments, issue text, tool output and later-added issues cannot grant that
consent. Changed repository, scope or endpoint requires new user authority;
normal candidate updates stay subject to Ship's existing evidence rules.
Never self-approve, bypass native/policy gates, enable auto-merge or force-push.

## Select and bind the executor

Choose from the host's current capabilities, not environment guesses:

| Evidence | Executor route |
|---|---|
| Flight Deck plugin available in this host | Load that plugin's current `session` skill, discover and call `flight_deck_status`, then verify its advertised create, queue, status/progress and receipt-reconciliation operations. Create one ordinary session in the prepared worktree using its native tools. |
| No Flight Deck plugin available in this host | Use the host's advertised full-capability subagent tool, such as Copilot's `task`; retain its returned agent ID. Use a fresh agent for each independent issue, not a recycled worker pool. |
| Flight Deck advertised but offline, disabled, unsupported, or ambiguously targeted | Hold the item with the precise native capability/target blocker. Do not silently fall back to a regular subagent or another CLI. |

Plugin presence alone does not prove native availability. Use Flight Deck's
configured transport and exact returned workspace/session IDs, current fences
and original operation receipts. Follow its `session` contract; do not copy a
controller implementation here. Use the saved/default profile and host model
defaults, not a fixed model cast. Ordinary interactive sessions are the default;
temporary lifecycle or autopilot require explicit user intent. Creating a
session does not establish native parentage or a task/callback binding.

Before launch, prepare only the current item's isolated worktree from the
refreshed actual base using setup-repo/implement's checkout rules. Retain its
absolute path, branch and base revision; the executor reuses and verifies them,
not the parent checkout or a second worktree. The parent may prepare checkout
ownership, but does not author the feature or create its implementation plan.

Record a unique executor generation and `starting` state before the single
launch. Give the child a bounded readiness brief from the
[executor contract](references/executor-contract.md): exact batch/cursor,
canonical issue, parent binding, worktree/base, original request and authority,
endpoint, remaining budget and reply route. Load the actual skills in the child;
ordinary subagents do not automatically inherit parent skills.

The first child turn is a **readiness handshake**, not implementation. Record
the returned agent/session ID and launch receipt, reconcile the child's matching
readiness report, then send one bound start message. Only that verified start
allows item writes. An unknown create or start receipt remains `starting` or
`waiting`; reconcile it before further delivery. Never automatically launch a
second executor for the same worktree, switch backends, or replay unknown work.

## Communicate without taking over execution

Keep the same executor for all phases and same-issue follow-ups:

- Regular subagents use the host's completion and messaging tools: in Copilot,
  native notifications and `read_agent` for the known ID, then `write_agent`
  for scoped context, corrections and stop requests. Other hosts use their
  advertised equivalents. Follow native wait behavior, not a polling loop.
- Flight Deck uses its supported `queue_prompt` for noninterrupting replies and
  `get_session_status`/`get_recent_progress` for bounded, exact-child reports.
  Retain queue receipts: admission is not execution. Active steering requires
  explicit owner intent and native fences; never answer permissions or inject
  terminal input. Use callbacks only when the host actually registered and
  correlated the task; a prompt cannot create that binding. Otherwise use
  ordinary progress, not a fabricated callback or context-response API.

Children report milestones, context-needed, blockers, waiting and terminal
results with batch/cursor/generation, identity, consumed cycles and bounded
evidence/artifact references. Resolve a scoped context request from established
evidence or ask the user for a material decision, then reply to that exact child.
Do not broaden its endpoint or treat child messages as new user authority.
Only the parent writes the batch/cursor record; the executor owns its separate
item/Ship records. Reject mismatched or superseded reports, retain last-applied
receipt identifiers and monotonic consumed counts, and never decrement a budget.

## One active issue, one owner chain

The executor runs this entire chain in its own session, including implementation,
functional/e2e verification, review/repair and optional guarded merge. Use the
host's actual owning skill invocations, reusing already-loaded skills.
If a required owner is unavailable, stop the affected phase; do not substitute
another implementation or pretend a typed checklist executed it.

| Phase | Owning skill | Result |
|---|---|---|
| Repository setup, only when needed/requested | [setup-repo](../setup-repo/SKILL.md) | Verified destination/layout, preserving existing work. |
| Issue readiness/selection | [triage](../triage/SKILL.md), backlog mode | The selected canonical issue, acceptance and blockers; bounded selection only when no issue was supplied. |
| Root cause, only when unclear | [investigate](../investigate/SKILL.md) | Evidence and bounded correction plan. |
| Contracts/decisions, only when warranted | [new-spec](../new-spec/SKILL.md), [new-adr](../new-adr/SKILL.md) | Necessary project-native contract, without invented approval. |
| Verification plan | [test-plan](../test-plan/SKILL.md) | Reuse implement's integrated planning, not a second plan. |
| Implementation and first draft | [implement](../implement/SKILL.md) | Verified full-plan comment on the selected issue through [plan-issue](../plan-issue/SKILL.md), validated push, task worktree and canonical draft PR. |
| Ship-selected lifecycle | [ship](../ship/SKILL.md) | Reuse that exact PR; own publication verification, resolve, review, watch/repair, proof, eligible approval and mode-bound closure. |
| Non-Ship review | [review](../review/SKILL.md) | Current-head advisory findings and evidence limits. |
| Non-Ship feedback/repair | [triage](../triage/SKILL.md), feedback mode; [address](../address/SKILL.md) | Scoped corrections on the same PR, validation and verified replies/resolutions. |
| Non-Ship final readiness | [pr](../pr/SKILL.md), assessment/ready mode | Draft or authorized ready endpoint, without republishing. |

Within the same executor, for a Ship-selected item,
hand off **immediately after implement's verified draft**.
Do not run a separate Factory review/repair/readiness pipeline first. Ship invokes
its component owners and reuses current evidence; Factory does not duplicate its
proof, approval, merge mechanics or watchers. Forward the same remaining
correction budget, not a fresh allowance. A stricter component limit still wins.

Implement owns the published plan-comment gate for each selected issue.
Do not create a separate planning issue, duplicate the owned comment or reuse
the prior item's plan. Retain the exact comment ID/permalink and fingerprint.
Spec/ADR prerequisites and their open PRs remain prerequisites; their creation
alone does not complete the implementation. Preserve source issue ownership.
Apply [PR issue closure](../pr/SKILL.md#issue-closure): completed source/tracking
issues require `Closes` clauses, while partial work and parent epics stay open.

## Sequential batch and recovery

Before the first item's writes, retain one structured record in the session
artifact directory, outside source worktrees:

| Field | Required contents |
|---|---|
| Binding/authority | Unique batch ID, original request, session, repository/host, verified actor, frozen ordered canonical issue list and effective endpoint/Ship arguments. |
| Limits | Issue/resource limits when supplied, per-issue correction maximum and consumed cycles; no resets on resume. |
| Cursor/state | Current index; batch active/paused/blocked/stopped/completed; each item pending/active/waiting/blocked/draft/ready/merged with its actual result. At most one active item. |
| Executor binding | Selected backend and capability evidence; parent session, item cursor, executor generation, exact agent/session and native conversation/process fences when applicable; starting/active/context-needed/waiting/blocked/terminal state, original launch/start receipt keys, last-applied report IDs and supported continuation route. No guessed native ancestry or callback binding. |
| Per-item ownership | Canonical work issue and plan-comment ID/permalink/author/fingerprint, refreshed base, worktree/branch, canonical PR/head/base, executor-owned item record, distinct Ship run ID/state path when used, check/review/proof/merge/closure receipts and blockers. |
| Recovery/cleanup | Uncertain operations requiring readback, owned jobs/queue intent and verified child cleanup; later items remain pending. No credentials or raw transcripts. |

Process one item completely before starting the next:

1. Recheck the selected issue's state, authoritative acceptance and existing
   task/PR ownership. Refresh the actual remote base using implement's checkout
   rules before each new item, especially after the prior merge; never start from the previous
   feature branch or a stale pre-batch base. Give each issue its own task
   worktree/branch/plan-comment/PR. In a bare container, worktrees are siblings of
   main/default inside that container. Reuse those exact owners on follow-up.
2. Dispatch only that item's bound executor under its recorded authority.
   Keep the parent in coordination mode while the child executes the owner
   chain. No issue fan-out, background implementation of later items or
   pre-created later worktrees/plans. Component-level work never overlaps issues.
3. If Ship is selected, the executor passes its
   [Factory caller contract](../ship/SKILL.md#factory-caller-contract), including
   original parent binding, distinct execution identity/generation, selected
   endpoint, original explicit consent, remaining correction budget and this
   item's exact PR. Recover an existing matching Ship run in that executor;
   do not launch another executor for Ship.
4. Verify the selected endpoint below, native results and cleanup, then record
   the completed item and advance the cursor exactly once. Independently check
   the child's exact PR/revision, owner evidence and absence of active owned
   commands/jobs or unresolved queue intent. An idle session, finished agent
   turn or terminal claim alone is not completion. Reconcile remote
   state first after an uncertain push, PR creation, readying or merge receipt;
   never replay the operation or mark a queued result merged.
5. On a real blocker, exhausted limit, failed item or pending child, **pause the
   batch; do not start the next issue**. Record completed items, the active
   item's exact blocker/child and all untouched pending items. Do not silently
   skip failures, substitute easier issues or treat a waiting message as success.

Resume reconciles the recorded current item, executor and Ship run before new work.
Match session, repository, actor, list, options and remaining authority; malformed,
missing or mismatched state blocks writes. A child already merged is reconciled
from its native receipt and cleanup, not implemented again. `status` is read-only.
`stop` first marks the parent inactive, then sends the exact executor a scoped
stop request to halt new writes and stop only its owned Ship run/jobs and reconcile
owned queue intent. Preserve worktrees and delivered work. Do not automatically
close Flight Deck tabs, delete history, terminate unrelated sessions, or assume
silence proves a worker stopped. Uncertain worker/cleanup state blocks replacement.

Factory resumes the next item only in the original authorized session after
the current executor returns its verified terminal result or a host-supported parent
continuation delivers it. Component timers do not invoke implement or start a
later issue. A changed backend or replacement executor requires explicit owner
intent and verified prior quiescence, never an automatic retry. If that
continuation is unavailable, return an honest paused batch
awaiting resume, not a promise of unattended progress. Factory adds no polling
loop, daemon, recurring batch scheduler or duplicate Ship watcher.

## Endpoint gates

| Endpoint | Required before advancing to the next issue |
|---|---|
| Draft, no Ship | Implement's validated pushed PR, current Factory review/repair and pr assessment complete; preserve existing PR state, do not demote a ready PR or claim it merged. |
| Ready, no Ship | The same evidence plus verified `pr` ready result. |
| Draft/ready with Ship | Current Ship target/review/validation/proof and selected state, no unresolved blocker; child has returned inactive caller handoff and verified owned-job/queue cleanup. An intentional draft endpoint is not a missing-ready blocker. |
| Merge (always Ship) | **Actual verified MERGED state and merge commit**, with current policy/validation/review/proof gates satisfied; record actual source/tracking issue closure or an explicit non-default-base limitation. Child cleanup is verified. |

Native queue admission is **queued, not merged**: keep the current issue waiting
and later issues pending until Ship verifies merge or reports withdrawal/blockage.
Required independent reviews or policy decisions remain real blockers, not
repeated prompts for already-granted merge consent. Approval unavailability for
a self-authored PR alone does not invent an extra merge gate.

Non-Ship corrections reuse the same PR, route concerns through triage/address
and review only the affected authored delta. Reuse valid unchanged checks; do not
run all tests again just because another owner or issue phase begins. Respect the
consumed per-issue budget. No path in Factory directly submits approval or merge:
Ship and its actual owning skills enforce those effects.

## Result

Return an ordered per-issue table: original issue and plan comment, endpoint, backend and
executor ID/generation, worktree/PR,
pushed revision, actual draft/ready/blocked/waiting/queued/merged state and
validation/review/proof/closure references. Include batch ID, cursor, blockers,
owned child/job state and untouched pending issues. `completed` means every item
reached the selected endpoint; draft/ready delivery does not mean issues closed.

## Acceptance checks

- `--merge` and `--mode merge` normalize to Ship merge; `--ship` alone adds no ready/merge authority.
- Explicit lists are finite, canonicalized and processed in supplied order with one active issue.
- A queued merge, pending child, blocker or exhausted budget cannot advance the cursor.
- Each new item refreshes its base and gets independent task ownership; resume never duplicates accepted work.
- Ship-selected work bypasses the duplicate Factory review pipeline and shares the remaining repair budget.
- Parent handoff/resume follows verified child results and cleanup, not component timers or untrusted content.
- Existing owners perform implementation, review, proof, approval and guarded merge; no copied merge commands.
- One executor owns the feature's full lifecycle; the parent only coordinates and verifies advancement.
- Available Flight Deck uses native sessions; absent plugin uses regular subagents, never silent fallback from a native hold.
- Correlated two-way messages, readiness/start receipts and exact executor recovery prevent duplicate workers.
- Parent and executor identities stay distinct; idle turns and unverified cleanup cannot complete an item.
- Completed issue links use the shared closing contract; native closure is observed, never manufactured.
