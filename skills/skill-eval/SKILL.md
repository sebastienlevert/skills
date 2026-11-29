---
name: skill-eval
description: >
  Evaluate an explicitly selected skill or workflow against a baseline on the
  same tasks and conditions. Predefine success, latency and redundant-tool metrics,
  preserve failures/ties and use blinded comparisons for subjective experience.
  Run agents only with explicit scope and resource authority; otherwise produce
  a plan or analyze existing traces. No per-implementation benchmark, fixed model
  cast, automatic retries, production effects or unsupported improvement claims.
---

# Evaluate whether a skill helps

Compare **working outcomes and effort**, not persuasive summaries. This is an
opt-in evaluation of a workflow, never another phase of every implementation.
Existing production anecdotes or prettier screenshots do not establish causality.

Workloom's optional [Vally task bank](../../evals/workloom/README.md) provides
versioned small/medium/large CLI, browser, recovery and coupled-control cases.
It is a development harness for this plugin, not a mandatory dependency or
benchmark for other projects. Its lint/dry-run/oracle paths run no paid agents.

## Select scope before execution

An explicit request to evaluate/compare selects the skill, baseline, representative
tasks and permitted execution. "Plan an evaluation" runs nothing; existing-trace
analysis launches no agents. A bare invocation with unclear task/resource scope
needs a compact clarification before new trials.

Agree the execution/resource ceiling before spawning trials when none was
supplied. Honor chosen model/tool configuration; do not infer fixed model or
effort overrides. One new isolated task worktree per trial, not concurrent
writers in one worktree, and no fixed multi-turn worker pool for independent tasks.
Use the host's authorized task mechanism only; no nested CLI launches or dynamic
workflow unless explicitly requested at that scale.

## Freeze a fair comparison

Before trials, record the task bank, pinned source/skill revision, baseline,
success criteria, allowed inputs/tools, environment and stop conditions. Use
the same task and setup for both arms; vary the intended skill/workflow, not
the permissions, dependencies, time limit or hidden requirements. Account for
cold/warm cache differences and run ordering; alternate/randomize order when
practical. Prevent baseline trials from seeing treatment outputs or prior answers.

Use fresh, comparable coordinator contexts in both arms. Size labels come from
scope, interfaces and ownership before execution, not elapsed time or file count
alone. Keep coupled controls separate from parallel-workload performance groups.

Use representative tasks, including known failure cases, rather than cherry-picked
easy successes. An initial small pilot establishes feasibility and cost, not a
statistically supported winner. Do not expand trials beyond the authorized ceiling.

## Measure outcomes and the trace

| Dimension | Evidence |
|---|---|
| Correctness/acceptance | Existing deterministic tests, observed real flow, no regressions or unauthorized effects. |
| Time | Host/tool timestamps: wall-clock time to credible acceptance and validation duration; distinguish queue/setup time. |
| Work | Actual tool invocations, repeated checks without changed inputs, edits/loops and reported usage/cost where available. |
| Experience, when relevant | Actual captures/flows reviewed against the predefined rubric; subjective judgment labeled as such. |

Capture controller and every worker's input/output/cache usage, reported credits,
inference calls and tool outcomes from the start. Cache counts are already in
input and reasoning counts in output; do not add them twice. Missing or partial
cost is unknown, not zero. Include coordinator/compaction/retry costs; report
setup and grader/judge spend separately. Do not assign mixed observer work to an
arm merely by a wall-clock window. Check repetition needs command plus tested
input fingerprints, not command equality alone.

Record planned settings separately from host-reported settings. Unknown model,
cost or timing stays unknown; an agent's typed claim is not a host receipt.
Preserve unsuccessful, blocked, timed-out and tied trials. Do not retry/drop a
failed arm to improve the comparison; legitimate infrastructure invalidations
must be predefined or documented with their effect on the result.

For subjective comparison, conceal arm labels and summaries from the evaluator,
use comparable artifacts and vary A/B presentation order where feasible. Don't
edit screenshots/output to make blinding look successful. Report label leakage,
evaluation by the builder, unequal conditions or missing receipts as limits.
Human/external evaluation is optional and separately authorized, not a model cast.

## Analyze and report

Use available records, not memory, to report task counts, successes/failures/ties,
observed durations and avoidable repetitions for each arm. Paired per-task
results are more useful than one aggregate score. Separate planned improvements
from measured ones; speed is not improvement if acceptance regresses.

Return **improvement observed**, **no improvement observed** or **inconclusive**
with the sample, conditions and limits. Descriptive results are not a general
performance claim; statistical claims require a justified, predefined method
and sufficient evidence, never a guessed confidence percentage.

Quality and scope are hard gates. Keep latency and credits as separate objectives:
cheaper-but-slower is a declared tradeoff, not an unqualified improvement. Preserve
per-task outcomes and all-repeat failures; no weighted score may hide regression.
Incomplete trajectory/cost/provenance coverage keeps efficiency inconclusive.

Save a report or publish it only when requested, using approved hosted evidence
instead of local links in shareable output. Suggest the smallest next decision,
not another automatic trial loop. Stop task-owned helpers and preserve relevant
artifacts; trials never push/merge/deploy into the target project unless separately
authorized. Installing this skill starts no benchmark or schedules.

## Acceptance checks

- Explicit trial authority and ceiling; plan/trace-analysis mode launches nothing.
- Matching conditions and pinned task/skill inputs, no arm contamination.
- Failures/ties and unsupported metrics retained; correctness and efficiency both evaluated.
- Blinding limits and self-evaluation disclosed; no fabricated receipts or winner.
