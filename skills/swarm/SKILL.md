---
name: swarm
description: >
  Coordinate one native-host swarm for substantial independent implementation,
  research, review, or proof work. Owner skills route eligible work automatically;
  simple or coupled work stays direct. Uses one scoped ledger and serial
  integration; it is not a permission boundary or publication workflow.
---

# Swarm

Swarm is an execution strategy owned by the active
[implement](../implement/SKILL.md), [research-brief](../research-brief/SKILL.md),
[review](../review/SKILL.md), or [prove](../prove/SKILL.md) skill. Those skills
select it automatically when allowed by configuration/host policy and the work
is substantial and can be divided into independently useful, bounded tasks.
Keep simple lookups, small changes, coupled
work, and one continuous trace direct. Swarm does not replace the owning skill,
change the user's ask, or create permissions.
Plan-only/dry-run requests describe the approach without creating ledgers,
worktrees or agents. Configuration opt-out and stricter host/user limits win.

The controller remains responsible for task scope, plan and ledger, host
admission, integration, and the final outcome. A worker handles only its
assigned task. Do not create another CLI, use a nested swarm, or let workers
push, publish PR comments, approve, or merge.

Before dispatch, give one concise user-visible preflight: why this work benefits
from parallelism, resolved role model IDs/effort, concurrency/total limits,
independent ownership and the controller's validation/publication plan. Show
requested settings separately from actual host reports; unknown stays unknown.
Report meaningful task returns, integration, mismatches and blockers without
dumping raw prompts, private context or tool output. Final reporting identifies
the integrated candidate and evidence, not merely a count of agents launched.

## Route for useful parallelism

Scope material ownership units before choosing agents. Prefer a few complete
outcomes over one worker per file or a fixed persona cast. The graph must expose
real independent work, not manufacture it by splitting a continuous trace.
Estimate net benefit from available task/check evidence: work that can overlap
versus context, worktree and integration overhead. Do not run another benchmark
just to choose the route.

Call `route <plan.json> [--config <override.json>]` before creating a ledger.
It checks the scoped graph and configured capacity without creating agents or
worktrees. A serial graph, disabled swarm, concurrency of one, or insufficient
total-agent budget stays direct. This is a capacity/independence check, not a
task-size or cost oracle: tiny units still stay direct. For an eligible substantial
graph, dispatch its independent work rather than quietly executing every unit
in the controller. Missing native tools or stricter host limits remain explicit
limitations, not a claim that a swarm ran.

Use **one current-session controller** by default. Keep its role settings honest
if the host does not report them; missing telemetry is not a reason to launch a
second expensive lead. The controller scopes once, issues compact worker
contracts, integrates returns and owns one final validation gate. Do not copy
the full conversation or owner skill into every worker, reread their owned
source, or add a judge/reviewer round merely because workers were used.

## Plan and dispatch

Describe a bounded outcome for each task, its role, dependencies, authorized
read paths, write paths, and any narrowly scoped checks. The graph must be
acyclic; write regions must not overlap. Keep read-only research, review, proof,
and coordinator tasks without write paths. Use the existing native controller
and its ledger, not an external orchestration process.

Prefer one ready-wave preparation call over separate shell processes for each
claim and worktree. It reserves capacity durably before preparing isolated
snapshots and returns native task requests; it never launches agents itself.
Respect each returned request and the native receipt lifecycle below.
Do not repeatedly call dispatch/status when no work is ready; wait for known
native completion, then accept its result and fill released slots.

Dispatch follows this order:

1. **Reserve** a ready task in the ledger. This records the reservation and
   consumes an active slot before any native work is launched.
2. **Prepare** its isolated sibling worktree (or detached snapshot for
   read-only work) and verify the recorded baseline and ownership.
3. **Task** it through the host's native subagent task tool, passing only
   the prepared request and scoped prompt.
4. **Bind** the host's execution receipt to the reservation.
5. **Return** the host completion receipt, summary, and worker commit where
   applicable. Report model or effort only when the host reports it.
6. **Integrate serially** on the canonical branch. Accept each returned result
   before integrating the next; dependent work becomes ready only after its
   prerequisite is integrated.

An uncertain launch or completion is not permission to replay it. Reconcile
the recorded state first. Workers may run only the explicit task-level checks;
they must not each run the whole project suite. The owning controller validates
the integrated current candidate through [implement](../implement/SKILL.md),
reconciles evidence into the final brief through
[research-brief](../research-brief/SKILL.md), owns the final review through
[review](../review/SKILL.md), or records current-candidate acceptance through
[prove](../prove/SKILL.md).

## Execute the guarded lifecycle

The controller calls the bundled [ledger](scripts/swarm.mjs), not a new CLI
session or workflow fleet. Keep its state/plan/catalog/receipts in the session
artifact directory outside source checkouts. Native task admission and normal
tool permissions remain authoritative.
For writing work, use the owning skill's verified isolated task branch/worktree,
never the PR target/default branch as the integration checkout.

```text
node <skill>\scripts\swarm.mjs init <state.json> --plan <plan.json> --catalog <host-models.json> [--config <override.json>]
node <skill>\scripts\swarm.mjs dispatch <state.json> --revision <observed-revision>
```

The plan is `{ "root": "<clean canonical checkout>", "tasks": [...] }` with
1-64 task contracts. Each task
has `id`, `title`, `outcome`, `role`, `dependsOn`, `readPaths`, `writePaths` and
`checks`. IDs are stable slugs; paths are repo-relative Git-style names, with a
trailing `/` for an owned directory. No globs, traversal or shared writer regions.
The catalog comes from the host's current available models, never a worker's
guess or a scraped credential cache. Do not hardcode model versions.

`dispatch` fills available slots from dependency-ready tasks, persists every
reservation, prepares their worktrees and returns `requests` with task IDs,
scoped prompts and model/effort/context requests. Pass those compact requests
to the native task tool. A preparation failure retains its active reservation
and owned snapshot; recover it or release it with confirmed-not-started evidence,
never blindly replay the wave. Successful prepared requests also remain recorded.

The separate guarded commands remain available for recovery or a deliberately
selected task. `claim` records the reservation and returns a Git worktree
preparation argument list; execute it as data in the canonical checkout, then:

```text
node <skill>\scripts\swarm.mjs prepare <state.json> <task-id> --revision <observed-revision>
```

Only the prepared output supplies the scoped prompt and model/effort/context
request for the host's available subagent tool. Select a suitable available agent
type, respecting custom agents and host policy. If the requested fields are
unsupported, report that limitation rather than launch another CLI or silently
change models. Do not send secrets or unrelated private context.

After native admission, `bind ... --receipt <receipt.json>` records `agentId`,
`source`, and optional host-reported `model`/`effort`. After completion, `return`
uses that same ID, `status` (`completed`, `failed`, `cancelled`), `summary`, and
an actual `commit` for writing tasks. Reported settings can arrive at completion;
unreported fields remain unknown. A worker's own model claim is not a host receipt.

Call `integrate ... --revision N` serially; it verifies every worker commit,
including renamed/reverted paths, then cherry-picks only that owned history.
Native workers never push or publish. Read-only results are accepted without
source edits. `status` returns active slots, candidate, requested/reported settings
and `readyForValidation`—that last flag is not a passing test or delivered PR.

`pause` stops new dispatch/integration, not native agents already running.
Use supported host controls and reconcile their actual completion. `release`
requires a confirmed `not_started` receipt for an unbound reservation; never
release unknown delivery or relaunch it blindly. For an owned integration
conflict, preserve the checkpoint, resolve/validate semantically, then use
`reconcile ... --receipt` with the actual clean commit and summary. Never reset
or discard other work. `close` releases controller ownership only when execution
and integration are settled; it does not delete branches/worktrees or merge a PR.

Every mutation uses the exact latest `--revision`; record returned revisions.
The ledger has exclusive controller and update locks, and it rejects an
unexpected canonical branch/head or dirty checkout. Changed target or external
work requires affected reconciliation, not an override of the guard.

## Planning with a delegated lead

A delegated planning lead is a `coordinator`-role task in the **same** ledger,
with read-only paths. It consumes a reserved concurrency slot and, when set, one
unit of the total-agent budget like every other native task. Each reservation
counts, even if execution is confirmed not to have started. The controller may
seed a rough graph, reserve and accept the lead's read-only result, then revise
only tasks that have not started. Revise the existing ledger with:

```text
node <skill>\scripts\swarm.mjs revise <state> --revision N --plan plan.json
```

Revision requires no in-flight workers and a clean canonical checkout at its
recorded branch and head. Keep completed task contracts unchanged and preserve
the launch count. Do not create another ledger or reset either budget for a new
planning round.

A delegated lead is **not required** to verify the controller's model or effort,
or solely because those settings are missing or differ from a default request.
Keep the existing controller and label unreported settings unknown. A delegated
lead is optional only for a distinct, substantial planning question or explicit
owner request; it is not a duplicate coordinator, automatic escalation or way
to switch the parent model. Coordinator-role configuration applies to such a
native task; it does not reconfigure the current session. Inherited settings
and overrides remain subject to normal host policy.

## Model selection and limits

Defaults resolve by role from the live host catalog: `coordinator` requests
`sol` / `high`; `implementation`, `research`, `review`, and `proof` request
`luna` / `high`. The family selectors choose the latest numeric full-family
`gpt-*` model present in that catalog; this is version selection, not a
capability ranking. Exact model IDs can be configured instead. The catalog
must be live for a run.

These are requests to the native host, not forced model switches. Host policy
decides admission and execution. Keep requested settings distinct from
host-reported settings: an absent model or effort report stays unknown, and a
catalog that omits capability details does not prove support. Never claim an
actual model or effort unless the host reports it with its receipt source.
Configuration and catalog data do not grant access or permission.

The default concurrent-task cap is four; configuration may lower or raise it
from 1 to 64. An optional total-agent limit is also enforced by the ledger. See
[configuration](references/configuration.md) and its
[example](references/config.example.json).

For proof/research/validation work, isolate mutable test data, browser contexts,
ports and artifact directories as well as source snapshots. Include those
assignments in the task outcome. If independence cannot be established, serialize
the work instead of risking shared-fixture results. Proof must refer to the
integrated candidate; later source changes invalidate affected evidence.

Git worktrees, task path ownership, canonical-branch cleanliness, commit
ancestry, and ledger locks guard against accidental overlap, stale results, and
unowned changes. They are workflow safeguards, **not a permission or security
sandbox**. The host's existing tool, repository, and user policies remain in
force.
