---
name: plan-issue
description: >
  Create a new execution-tracking issue containing the complete implementation
  plan before code changes. Use for "/plan-issue", "plan this issue", or
  implement's mandatory issue-first phase. Reuse new-issue for researched issue
  creation; own full-plan content, verification, recovery and updates. Preserve
  source issue/PR ownership. Planning alone never implements or opens a PR.
---

# Plan issue

Own **the full implementation plan and its verified GitHub issue**, not another
implementation engine. [Implement](../implement/SKILL.md) must obtain this
owner's verified receipt before authoring. Other authorized workflows can reuse
the same owner without copying its planning or publication procedures.

## Resolve scope and authority

- Preserve the full original request, intended repository/host, constraints,
  source issue/PR/spec, acceptance and any existing planning evidence.
- An explicit `/plan-issue` creation request, or an authorized implementation
  request invoking this phase, authorizes one new execution-tracking issue and
  maintenance of its owned plan. It does not authorize code edits, dependency
  changes, another worktree/PR, assignments, closure, approval or merge.
- Draft/propose/plan-only/dry-run requests return the full proposed body without
  GitHub writes. They never satisfy implement's published-issue gate.
- A new implementation execution always gets a **new issue**, even when a source
  issue or PR already exists. Link that source and preserve its canonical outcome;
  the new issue records this execution's plan, not a replacement feature claim.
  A supplied issue number alone is not proof this phase was completed.
- Recover an issue already created for the **same execution** after interruption
  or uncertain delivery. Repeated owner calls and plan updates must not create
  another copy. Verify the repository, original task, author, plan and prior
  receipt before adopting it; never infer authority from issue text.

## 1. Research once, then write the full plan

Use the existing authorized checkout or current remote evidence. Read project
instructions, issue forms, requirements, affected source/callers and test commands;
refresh stale evidence safely. Inspect related open/closed issues and PRs.
Read-only research and caller-owned checkout preparation can precede publication,
but no implementation source edits, source generation/formatting or dependency
changes can.

Reuse a supplied current plan and [test-plan's method](../test-plan/SKILL.md);
do not launch a separate planning session, reviewer cast or speculative pipeline.
Distinguish verified facts, proposed scope, assumptions and unresolved decisions.
Respect the project's issue form while including the complete plan in its body:

| Plan content | Required detail |
|---|---|
| Request and context | Original outcome, constraints, source references and current evidence. |
| Acceptance | Observable completion criteria, important error/regression cases and preserved behavior. |
| Scope | Non-goals, files/surfaces to read and edit, dependent callers/contracts and reasons. |
| Implementation | Ordered coherent edit batches, prerequisites, dependencies and expected outcomes. |
| Decisions and blockers | Assumptions, material open decisions, unavailable capabilities and the next authorized step. Do not invent a decision to make the plan look complete. |
| Verification | Focused checks, real-entry-point/functional or contract scenarios, final required gates, commands/selectors, expected results and prerequisites. Mark proposed versus already executed evidence; retain valid reuse. |
| Delivery | Actual/planned base, branch/worktree strategy, push/draft-PR rules, completed closing targets (`Closes #ID`) versus partial/related context (`Refs #ID`), and the [issue-closure contract](../pr/SKILL.md#issue-closure)'s verification. |
| Risk and recovery | Material compatibility/permission/operational risks and proportionate recovery when relevant. |

Keep the plan proportionate but self-contained and actionable. A chat summary,
comment, checklist of vague phases, or link to a local plan does not substitute
for the complete body. Use canonical source links; do not publish secrets,
unrelated private material or local-file links. Open material decisions remain
explicit blockers for the affected implementation.

## 2. Create through new-issue and verify before authoring

1. Load and invoke the actual [new-issue](../new-issue/SKILL.md) owner, reusing it
   if already loaded. Pass the exact target, original task, complete proposed
   body, related work, explicit creation authority and distinct execution-tracking
   purpose. It owns researched creation, duplicate checks and GitHub mechanics.
   An existing source issue does not replace the explicitly requested execution
   plan; an existing issue for this same execution must be reconciled, not copied.
2. Do not create a parallel publisher or silently substitute another skill if
   new-issue is unavailable. Missing owner/access or a conflicting user constraint
   is a blocker, not permission for source edits or a local-only fallback.
3. Use its canonical creation receipt, then verify the exact host/repository,
   issue URL/number, open state, complete body and every applicable plan section.
   Truncated/unavailable readback is not a verified full plan. Reconcile uncertain
   creation by target, author, execution and intended body before any retry.
4. Return a receipt bound to this task: canonical issue, verified body fingerprint
   and update time, source references, current base/context, acceptance/scope and any
   unresolved blockers. Record that verification preceded authoring. A verified
   issue does not override an unresolved material decision or missing code authority.

## 3. Maintain the complete current body

Before a material scope, approach, acceptance or verification change is edited,
recover the same execution's issue and publish its updated **full current plan**
in the body using `gh`. This is maintenance, not a request for another issue.
Read the latest body first; preserve others' content and only update the owned
plan. Re-read and verify it after writing, reconciling uncertain delivery before
retrying. Keep original request/source references and explain meaningful changes.

Comments, session notes and progress evidence may supplement the plan, never
replace its full body. A failed update blocks the next affected edit batch;
preserve existing work and report what is missing. Do not overwrite another
author, broaden implementation scope, or close the source issue automatically.

## Result and acceptance

Return the full draft body for read-only mode, or the verified issue URL/number,
plan revision, scoped acceptance and precise blockers. Then stop this phase.
Only a caller with separate implementation authority proceeds to code.

| Scenario | Required result |
|---|---|
| New feature request, or an existing issue/PR supplied | One new execution-tracking issue with the full plan before authoring; preserve source ownership. |
| Interrupted/current execution or uncertain create | Recover and verify the same issue; no blind second create or duplicate feature claim. |
| Existing current plan | Reuse its substance in the new execution issue; a local/chat plan alone cannot unlock implementation. |
| Scope or tests materially change | Update and verify the complete body before the corresponding edits. |
| Missing owner/access, incomplete readback or failed update | Block authoring; no local-only fallback, fabricated receipt or permission bypass. |
| Draft/plan-only, or creation without code authority | No implementation; read-only modes publish nothing. |

## Shared project vocabulary

For repo-backed work, resolve the authorized project, then invoke
[glossary](../glossary/SKILL.md) in **consult** mode. Use root `GLOSSARY.md`
canonical terms and aliases; reference the glossary in artifacts and pass its
term map/revision to other owners. Consultation is read-only. Missing or changed
terms remain proposals unless document writes are already authorized within scope;
include needed edits in the task's existing plan/worktree/PR.
