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
may select it automatically when the work is substantial and can be divided
into independent, bounded tasks. Keep simple lookups, small changes, coupled
work, and one continuous trace direct. Swarm does not replace the owning skill,
change the user's ask, or create permissions.

The controller remains responsible for task scope, plan and ledger, host
admission, integration, and the final outcome. A worker handles only its
assigned task. Do not create another CLI, use a nested swarm, or let workers
push, publish PR comments, approve, or merge.

## Plan and dispatch

Describe a bounded outcome for each task, its role, dependencies, authorized
read paths, write paths, and any narrowly scoped checks. The graph must be
acyclic; write regions must not overlap. Keep read-only research, review, proof,
and coordinator tasks without write paths. Use the existing native controller
and its ledger, not an external orchestration process.

Dispatch follows this order:

1. **Reserve** a ready task in the ledger. This records the reservation and
   consumes an active slot before any native work is launched.
2. **Prepare** its isolated sibling worktree (or detached snapshot for
   read-only work) and verify the recorded baseline and ownership.
3. **Task** it through the host's native task/session mechanism, passing only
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

## Planning with a delegated lead

A delegated planning lead is a `coordinator`-role task in the **same** ledger,
with read-only paths. It consumes a reserved concurrency slot and, when set, one
unit of the total-agent budget like every other native task. Each reservation
counts, even if execution is confirmed not to have started. The controller may
seed a rough graph, reserve and accept the lead's read-only result, then revise
only tasks that have not started. Revise the existing ledger with:

```text
revise <state> --revision N --plan plan.json
```

Revision requires no in-flight workers and a clean canonical checkout at its
recorded branch and head. Keep completed task contracts unchanged and preserve
the launch count. Do not create another ledger or reset either budget for a new
planning round.

The controller may omit a delegated lead only when its **host-reported** model
and effort already satisfy the resolved coordinator role. A requested setting,
catalog entry, or assumed default is not host-reported execution. Inherited
settings and overrides remain subject to normal host policy.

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

Git worktrees, task path ownership, canonical-branch cleanliness, commit
ancestry, and ledger locks guard against accidental overlap, stale results, and
unowned changes. They are workflow safeguards, **not a permission or security
sandbox**. The host's existing tool, repository, and user policies remain in
force.
