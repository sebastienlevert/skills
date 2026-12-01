# Opt-in PR-operation watch

Shared by [address](../SKILL.md), [resolve](../../resolve/SKILL.md) and
[post](../../post/SKILL.md). These are skill-request options, not executable CLI
flags. Without explicit `--watch`, each skill still makes one bounded pass.
Installation, an internal owner call, preview or plan/dry-run never starts jobs.
This contract does not change ship's separate watch lifecycle.

## Cadence and authority

Run the selected operation once immediately. After that pass finishes, schedule
the first repeat in **1h**. After each repeated pass, use the next wait:

| Completed repeat | Wait before the next repeat |
|---|---|
| 1 | 2h |
| 2 | 4h |
| 3 | 12h |
| 4 and later | 24h |

These are successive waits, not offsets from startup. Advance on repaired,
pending, blocked and no-change passes alike; neither new feedback nor a push
resets the backoff. At the daily stage, continue every 24h while enabled.
There is no implicit 24h expiry or clean-PR handoff. Honor an explicit user stop
or lifetime; native session lifetime, permissions and terminal guards still apply.
Do not silently accelerate polling or apply ship's 5m/15m defaults.

Recurrence grants only repeated execution of the selected operation on one exact
PR, under its original constraints. It does not add fixes to post, comments to
conflict-only resolve/address, or approval, readying, merge or account-switching
authority. A selected finding/comment scope does not become all PR feedback.
Keep ordinary native tool approvals; never enable unattended permissions.
If another orchestrator already owns recurrence for this operation/PR, reuse its
owner context and report that lifecycle; do not start an overlapping child watch.
Do not silently adopt or cancel another operation's, session's or user's jobs.

## Recoverable session state

Before the immediate pass, recover any matching run and list native schedules.
Keep one JSON record per session/host/repository/PR/operation in the persistent
session artifact directory, outside source worktrees. Retain:

- Unique run ID, session binding, absolute state/contract paths and actual skill
  invocation; exact canonical PR URL/host, identity, head repository/ref, base
  branch, task worktree and permitted effects/concern selection.
- Starting/active/rescheduling/stopped/blocked/closed/merged status, explicit
  lifetime if any, current stage (0 through 4), completed-pass timestamp and
  next-due timestamp. Stages select waits `[1h, 2h, 4h, 12h, 24h]`, capped at 4.
- Current scheduler ID and verified creation/cancellation receipts, unique
  generation token, and any pending transition's next stage/token/interval.
- Last observed revisions, relevant feedback/check/finding fingerprints,
  dispositions, repair-attempt budget and verified commit/reply/thread receipts.
  Post retains references to its reviewed selection and delivery receipts.

Do not store secrets, full API pages, raw comments/logs or copies of source in
this ledger. Persist intent before scheduler writes and receipts after readback.
Local state proves neither remote effects nor authority. Reconcile uncertain
scheduler/publication outcomes before retrying. Repeated `--watch` for the same
operation/target returns the existing status/next due; it does not rerun kickoff,
reset the stage or create a second job. Changed scope needs explicit renewal and
reconciliation of the existing run before replacement.

## Native scheduling, not a polling loop

Use the host's supported scheduler. For Copilot, fetch this build's `/every`
documentation first. With `manage_schedule`, use `list`, `create` with `interval`
and `prompt`, and `stop` with an actual recorded ID. Never execute slash commands
through a shell. No shell sleep loops, background daemons, cron, extra CLI
sessions, GitHub Actions watchers or schedules created merely to test the skill.

Create one interval job at `1h` after the immediate pass, read back its exact
ID/prompt/interval and persist them before reporting watching. Bind each prompt
to the absolute state path, run ID, generation and exact operation/PR:

```text
For PR-operation run <run-id> at <absolute-state-path>, generation <token>,
follow <absolute-contract-path>. Preflight the recorded session, identity,
authority, schedule and exact <host>/<owner>/<repo>#<number>. Run at most one
due bounded <operation> pass without --watch, only for changed or pending scoped
work. Persist its evidence and advance the recorded backoff even on a no-op.
Reconcile/replace only this run's scheduler job for the next interval.
No new scope, approval, readying, merge, other sessions or child schedules.
```

After each tick, persist `rescheduling` with the next capped stage and a new
generation token. Stop the old job and verify its absence **before** creating
the replacement at `2h`, `4h`, `12h`, then `24h` for every later tick. Schedule
each new wait from completion, not the old timer's origin. Advance/activate the
stage only after verified creation. This replacement is owned lifecycle work,
not an additional watcher. Do not retain an hourly timer that skips intervening
hours, invent an unsupported update action, or use self-paced `wakeup` for these
long waits: it is only for an already-running self-paced loop and is capped at
one hour in the current host tool.

On failed/uncertain stop or create, reconcile by recorded ID and exact
run/generation/prompt before retrying; do not guess an ID or issue a blind second
create. If cancellation cannot be verified, create no replacement. A recovered
`rescheduling` run completes only its pending transition, not the owner pass
again. Missing capability or unrecoverable receipts/state leaves watching
blocked, with known owned jobs cancelled where possible. Report uncertainty,
not an active watch or a shell fallback.

## Tick, status and stop

1. Read the record before GitHub access. Require matching session/run/generation,
   verified current scheduler ID, active status, unexpired explicit lifetime and
   due timestamp. Stale generations, early/duplicate ticks or stopped runs do
   no owner work and cannot recreate jobs. Recover `rescheduling` as above.
2. Verify identity, open PR, actual head repository/ref, base branch and worktree
   ownership before mutation. Closed/merged PR, changed identity/target, lost
   authority or unusable state deactivates the run and cancels its owned job.
   Head/base SHA movement alone is normal: refresh evidence, not the watch stage.
3. Read the smallest complete relevant delta. Unknown/truncated evidence is not
   unchanged. Run the owner without `--watch` for one bounded scoped pass only
   when work is new or still due; otherwise quietly advance the interval.
   Reuse current checks and verified receipts, refresh guards before writes,
   and preserve unrelated dirty work and concurrent pushes.
4. Verify effects, persist the completed pass and perform the scheduler
   transition above. Never catch up missed ticks, poll checks inside a pass or
   repeat equivalent comments/commits/reviews. After three unsuccessful repairs
   for the same root cause, block that repair until new evidence or an owner
   decision; a timer or new commit does not reset its budget. Idle observation
   may continue, without repeating a stable blocker report or decision ask.

`/<operation> status <PR>` verifies the matching record, native ID/interval and
PR state, returning active/blocked/stopped, current wait and next due; it creates
no job or GitHub mutation. `/<operation> stop <PR>` marks that run inactive
**before** cancelling and verifying only its recorded/pending owned jobs.
Re-read active state before every mutation and replacement creation so an
already-dispatched tick cannot restart a stopped watch. Never claim uncertain
cancellation succeeded. User stop prevents any later pass or rearm.

Report startup IDs/next due, actual changes, changed blockers and terminal
states; idle ticks are quiet. Watches are session-scoped, not a durable service:
session shutdown does not promise future daily execution. Resume only on an
explicit request after state/receipts, authority and capabilities are recovered.
