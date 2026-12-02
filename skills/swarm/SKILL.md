---
name: swarm
description: >
  Optional parallel execution for explicitly selected substantial independent
  implementation, research, review or proof work. Keep coupled or capacity-limited
  work direct. The current session owns integration and validation; independent
  model review is conditional, not a mandatory extra stage. Not a permission
  boundary or publication workflow.
---

# Swarm

Swarm is an execution strategy owned by the active
[implement](../implement/SKILL.md), [research-brief](../research-brief/SKILL.md),
[review](../review/SKILL.md), or [prove](../prove/SKILL.md) skill. It does not
replace the owner skill, change the user's ask, create permissions, or publish.
Plan-only/dry-run requests describe the route without launching agents.
Configuration opt-out, stricter host/user limits and project rules win.

## Default: direct, not another session

Loading an owner skill, task size and cheaper worker tokens do not establish that
delegation pays. Measured collaboration can cost more and take longer than direct
work. Use swarm only when the user explicitly selects it or an authorized workflow
selects that strategy, and substantial independent units can actually overlap.
Keep one continuous trace, coupled migrations and capacity-limited work direct.

## Choose the route

Start with one preflight command; it reports the effective configuration
(user, repository and override layers merged) and the resolved worker model:

```text
node <skill>\scripts\swarm.mjs config <checkout> [--catalog <models.json>]
```

The `priority` setting (default `cost`) names the user's objective, not permission
to launch agents. A request for speed means `time`. Under either objective, stay
direct unless substantial independent work can overlap and plausibly save more
than setup, integration and coordination cost. Do not promise a speedup from file
count or a cheaper model. If the slowest unit is most of the work, stay direct.

| Route | Use when | Shape |
|---|---|---|
| **direct** (default) | Small, coupled, single-trace or capacity-limited work; no explicit strategy selection; or coordination is unlikely to pay. | The current session does the work and required validation. |
| **fanout** (fast lane) | A change splits into 2-8 substantial units with disjoint ownership behind stable interfaces, and no single chain of behavior-dependent modules dominates. | Parallel owners, controller integration/self-review, affected checks and the final gate. Independent model review is optional. See [Fast lane](#fast-lane). |
| **split** | Independent units that need isolation or recovery: long-running work, conflicting tooling or checkouts that must not share a tree. | Ledger, isolated worktrees, every ready worker in one response, one batched settle. See [split](references/split.md). |
| **delegate** (explicit compatibility path) | The user deliberately requests one-owner delegation despite its possible latency cost. Never the automatic fallback for a serial plan. | One synchronous worker owns the explicitly delegated change. |

Give one user-visible preflight line: the route, its reason and the requested
worker model/effort; report actual settings only when the host reports them.
Never split one continuous trace or a coupled migration across workers; a single
owner is the safe form of delegation.

## Keep the controller lean (every route)

- Read only the request and project instructions before an eligible dispatch. Do not explore source or
  read acceptance tests, specs or fixtures "to understand" the task before
  delegating: name them in the brief (acceptance tests as `checks` commands)
  and the worker reads and runs them. One listing or targeted search is fine
  when the brief needs a path.
- Never poll or work alongside a worker. Call workers **synchronously**; launch
  independent split workers as parallel calls in one response.
- Require compact returns that map each acceptance criterion to its evidence.
  Never read worker transcripts.
- Run checks with quiet output: a summary plus failures only.
- Batch safe shell steps into one command (for example, write the brief and
  generate its prompt together). Use the commands shown here; run the bundled
  script with `--help` only after a command fails, and never read its source.

**Controller budget when delegating.** Keep dispatch and returns compact. Reuse
valid check receipts, self-review the combined change against the requirements,
and read only what settles a concrete integration uncertainty. A medium/large
label does not require another model. Use `--verify` only for a named unresolved
concern or explicit independent-review request; otherwise run the owner's final
gate on the stable tree. Actual findings or failed checks may trigger one bounded
repair. Passing acceptance is not a general quality guarantee, but it does not
justify a review cast or another full-suite loop either.

## Delegate to one owner

1. Write a brief in the session artifact directory, outside the checkout:

   ```json
   {
     "id": "<slug>", "role": "implementation",
     "checkout": "<absolute task checkout>",
     "outcome": "<what must be true; point to the authoritative request>",
     "acceptance": ["<observable criterion>"],
     "constraints": ["<compatibility, invariants, risks>"],
     "checks": ["<exact command for each acceptance test or contract the request names>", "<focused existing command>"],
     "protected": ["<path the worker must not change>"]
   }
   ```

   Point to the request file or issue and to acceptance artifacts (tests, specs)
   instead of copying or reading them. Acceptance and risks come from your
   reading of the request, not from exploring the code. Put the exact command
   for every acceptance test or contract the request names into `checks` (one
   listing to find the files is fine) so workers execute it; workers' own tests
   do not replace it. List `protected` entries as literal repo-relative paths (for
   example, `node_modules/`), not descriptions.
2. Generate the worker contract:

   ```text
   node <skill>\scripts\swarm.mjs brief <brief.json> --catalog <models.json> [--verify | --repair <findings.txt>] [--config <override.json>]
   ```

   The catalog lists the host's current models: the model IDs the native task
   tool offers, or a host-verified catalog file (an array, or an object whose
   `models` array came from the native SDK). Pass the returned `request`
   model/effort and `prompt` **verbatim** (never rewrite, summarize or rename
   it: its first line binds the worker contract) to **one synchronous** native
   task, and follow the returned `controller` steps.
3. The worker derives every requirement from the authoritative request, edits
   the checkout in place in a few batched turns, runs its focused and
   functional checks, reviews its complete diff against those requirements, and
   does not commit, push, publish or start agents. The controller is idle
   meanwhile, so there is exactly one writer and no ledger is needed.
4. Optional independent verification for a named unresolved concern or explicit
   request: rerun the same command with `--verify` and send that prompt as one
   synchronous read-only task. State the concrete concern in the brief. The reviewer traces relevant requirements, including ones enforced by other
   components such as validators or catalogs, against the diff and returns only
   gaps or "No findings". Review correctness beyond examples, compatibility,
   simple design, meaningful behavior tests and scope/docs hygiene. Include
   untracked files, the highest-risk error path and a cross-module boundary.
   Reuse existing check receipts; reproduce a concrete concern, not the whole
   suite. Do not consult merely because the implementation is medium/large.
5. Repair ladder: on a verification finding, a failed gate or a specific
   concern, rerun the command with `--repair <findings.txt>` (the first 40 lines
   are kept) and send that prompt as one more synchronous worker task. If that
   also fails, fix it yourself with targeted reads. No unbounded retries.
6. Finish within the controller budget: the final gate and the diff stat.

Read-only roles (`research`, `review`, `proof`) use the same brief without write
access and return findings with file references. Isolate their mutable test
data, browser contexts, ports and artifact directories when work runs in parallel.

## Fast lane

Fan-out trades coordination for possible wall-clock savings: elapsed time includes
planning, the slowest unit, integration and required checks. Every controller turn
on the critical path costs time, so batch them. It can pay off only when the work is
truly separable: a unit that needs another unit's working behavior, not just
its interface (for example a generator that must run the solver to prove its
output), forms a chain that one unit has to build serially and then
integrate. When such a chain is most of the work, stay direct.

1. Plan in few turns. In one response, run the config preflight, read the
   request and list the acceptance tests (names only). Cut units along module
   or file boundaries with disjoint `writePaths`; give every shared file
   (manifests, README, registries) and each test file to exactly one unit. Each
   behavior owner must be able to write its focused tests; do not leave all tests
   or docs unowned for the controller to add later. Balance units by
   expected work, since the slowest unit sets elapsed time: split a heavy group
   of modules across units rather than bundling it, up to the concurrency
   limit. Write the shared contract that units rely on: signatures, data
   shapes, file layout and exact messages. The contract is the controller's
   main contribution.
2. Write the plan and generate the units in one shell command:

   ```text
   node <skill>\scripts\swarm.mjs fanout <plan.json> --catalog <models.json>
   ```

3. Send every unit request in **one response** as parallel synchronous tasks.
4. After all writers settle, reuse valid receipts and run missing or invalidated
   plan checks together. Self-review the combined diff. If a named concern remains
   or the user requests independent review, run `fanout ... --verify`: it returns
   only a read-only verifier and no implementation units, so it cannot replay their
   writes. Review size alone never triggers this command.
5. Map each failure or finding to its owning unit, write `{"<unitId>": "<findings>"}`
   to a file, rerun `fanout ... --repair <file>` and send those repairs in one
   response. Confirm each repair with focused checks, then run the owner's final
   gate once on the stable tree. One repair round; fix remaining cross-unit glue
   yourself with targeted reads.

Units share the checkout: they never run installs, formatters or generators
across the whole tree, never build copies or adapters for acceptance tests, and
report rather than fix another unit's failures.

## Models and limits

Defaults resolve by role from the live catalog: `review` requests `sol` / `high`
for independent quality judgment; `coordinator` also requests `sol` / `high`
(only for an optional native planning task, never the parent session).
`implementation`, `research` and `proof` request `luna` / `high`. A
family selector picks the latest numeric full-family `gpt-*` entry in the
catalog; it is version selection, not a capability ranking. Exact IDs can be
configured. If the worker role resolves to the same model as the session,
delegation saves no cost; stay direct unless a split saves time.

Requests are not forced switches. Report actual model/effort only when the host
reports them; unknown stays unknown. Concurrency defaults to four (1-64) and an
optional total-agent limit applies to split runs. See
[configuration](references/configuration.md).

## Boundaries

The owner skill keeps the final gate, review, commit, publication and delivery.
Workers never push, publish, approve, merge, start CLI sessions or nested
swarms. An uncertain launch or completion is reconciled, never replayed. Ledger
locks, worktrees and ownership checks are workflow safeguards, **not a
permission or security sandbox**; host and repository policies stay in force.
