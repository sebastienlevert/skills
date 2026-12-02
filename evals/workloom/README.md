# Workloom workflow evaluations

This is an opt-in development harness built on
[Microsoft Vally](https://github.com/microsoft/vally), pinned to `0.21.0`.
It evaluates complete workflows, not persuasive completion summaries.
The default bank replays **six real historical changes, three authored
greenfield builds and one authored brownfield change (also offered with hidden
acceptance tests) in full pinned repository snapshots**. The original 12
synthetic cases remain a separate smoke suite.
No paid trials,
LLM judges, dashboard server or scheduled benchmark start automatically.

## Representative repository bank

| Scope | Task | Routing |
|---|---|---|
| Small | Fix non-rendered media incorrectly satisfying proof publication | Direct control |
| Small | Fix CRLF regeneration without a Git-attributes workaround | Direct control |
| Medium | Add safe explicit workspace initialization and discovery | Adaptive |
| Medium | Rename Workloom across manifests, callers and legacy markers | Coupled direct control |
| Large | Build the deterministic approval-policy engine and lifecycle integration | Adaptive |
| Large | Deliver the portable HTML paper tool, reader, templates and review | Adaptive |
| Large | Build the `vault-run` game from a predefined rule set: map, engine, solver, analyzer, generator, replay and CLI modules | Adaptive |
| Large | Build `sheet-calc`, a spreadsheet engine: formula parser, functions, dependency graph and cycles, evaluation with error propagation, CSV I/O and CLI | Adaptive |
| Large | Build `task-graph`, a build orchestrator simulator: Taskfile parser with interpolation, graph and cycles, globs, staleness, N-worker schedule with critical path, DOT/JSON export and CLI | Adaptive |
| Large | Add opt-in `vault-run` rules 2 (guard sight, alarm, shadows) across all seven existing modules, with a versioned replay format, migration and new CLI flags, keeping rules 1 intact | Adaptive (coupled) |
| Large | The same rules 2 change with three of its seven new contract files hidden from the agent (`hiddenTests`) | Adaptive (coupled) |

The first six are actual changes from this repository's history, with 35–83
tracked starting files, not function stubs with a prescribed edit list.
The next three are authored greenfield builds (family `greenfield-build`) on the
same full repository: six or seven modules behind explicit contracts, each with
its own public contract test file (26-55 tests per task), so they test whether
subagents pay off on separable work. Their references live on the public
`benchmark/vault-run-reference`, `benchmark/sheet-calc-reference` and
`benchmark/task-graph-reference` branches, not in `main`; their tests were
mutation-checked against deliberately broken references.
The last is an authored brownfield change (family `brownfield-feature`): its
starting snapshot already contains the complete `vault-run` game, and one new
state shape (rules, alarm, shadows) must thread through all seven modules while
the 26 existing contract tests keep passing beside 24 new ones. It is coupled by
design (`units: 1`), so it tests whether a strategy keeps one owner where a
module split would conflict. Its reference is on `benchmark/vault-run-v2-reference`;
the starter fails every new test file and 34 of 34 targeted mutations were caught.
`repo-vault-run-v2-hidden` reuses it with `hiddenTests`: the solver, analyze and
replay v2 contract files grade the trusted copy but are removed from the agent's
`.benchmark/acceptance/tests` and from `task.json`, and the request says hidden
tests exist. Every other case gives the agent complete visible tests, so a cheap
model can iterate to green; hidden tests measure whether a strategy verifies a
written spec itself, which is where review or advice can change the outcome.
The requests
describe outcomes and public contracts; the agent discovers relevant files,
existing tests, conventions and dependent consumers. "Large" is relative to
this repository, not a calibrated duration or a cross-project difficulty claim.
The paper feature includes generated templates; their size is not independent
work or an excuse for more agents.

The versioned request bank is `repositories/bank.json`. `repositories/sources.json`
pins public base/reference commit and tree IDs plus SHA-256 checksums of the
captured archives and patches. Fixtures are committed so shallow CI checkouts
need no network or access to old Git objects. `repositories/capture.mjs`
regenerates them only from the declared revisions, with Git line-ending
conversion disabled; `node capture.mjs <case-id>` recaptures only the named
cases and leaves other frozen bytes untouched. Agent workspaces contain the full starting
tree but **no Git history or reference implementation patch**.
The host stages its already-installed lockfile-pinned dependencies; no per-task
package installation or download is performed.
Archive checksums bind exact bytes; text patch checksums bind canonical LF so
an ordinary Windows checkout of the harness cannot corrupt patch verification.

The reference implementation patches stay outside agent inputs. A read-only
copy of the acceptance tests is supplied under `.benchmark/acceptance/tests`,
so exact new public APIs, CLI shapes and UI automation hooks are an explicit
contract, not unprovided requirements hidden in a grader. These tests are
visible: this is not a hidden-test generalization claim.
Agents run them with `node .benchmark/acceptance.mjs [tests/<name>.test.mjs ...]`,
which mirrors the grader: it overlays the public tests as `tests/` in a temporary
copy of the checkout, so their `../` imports resolve to the product root, and it
never modifies the checkout. With no arguments it runs the task's
`acceptanceTests` from `.benchmark/task.json`; `--all` runs every public test.
Acceptance runs a separate trusted test overlay in a disposable copy, leaving
the candidate and its check fingerprint untouched. Reference cases must pass,
and unchanged starters must fail; neither synthetic oracle results nor missing
features count as measured agent performance. Existing historical Node/Playwright
browser tests are reused for the paper reader, with Chromium required and zero
skips accepted. This is the existing-runner fallback rather than rewriting the
historical browser tests for Playwright CLI.

**Adaptive means optional delegation.** The candidate can correctly stay direct
on any adaptive case. There is no minimum worker count or reward for launching
agents; launched workers must still be bound, observed and settled. The direct
arm rejects any delegation. Small and coupled (`routing: direct`) repository
cases are **no-split** controls: `maxWorkers: 1` lets the candidate delegate the
whole change to one owner, because model arbitrage rather than parallelism is
the cost lever, but a second implementation owner fails. Each owner may add one
read-only verifier and one same-owner repair (at most three task invocations per
allowed owner); unscoped tasks count as owners. Synthetic smoke controls keep zero
workers, matching their request text. Reports show observed routing, worker
count and controller share alongside quality, time and credits.

This is a representative **single-repository** bank, not a benchmark of all
software engineering. The large tasks add meaningful runtime, integration,
documentation and discovery work, but additional independently selected
repositories and repeated live pairs are needed before broader conclusions.
Published historical patches may also be familiar to a model; this is not a
claim of a contamination-free or blinded model-capability evaluation.

## Synthetic smoke bank

| Size | CLI/API | Browser UI | Workflow recovery | Coupled negative control |
|---|---|---|---|---|
| Small | Strict option validation and CLI errors | Empty/loading/error rendering and escaping | Unknown delivery cannot be replayed | Two-stage schema migration |
| Medium | JSONL intake and immutable upsert preview | Saved filters and malformed-storage recovery | Dependency/resource/lifetime scheduling | Four-stage schema migration |
| Large | Atomic revisioned import/export and concurrent-writer rejection | Complete loading/filter/persistence/retry flow with stale-response protection | Planning, idempotent history and real local Git integration/conflict preservation | Eight-stage schema migration |

[bank.json](bank.json) is the synthetic request, acceptance and write-scope contract.
Request **v2** expands explicit `inherits` recursively into both REQUEST.md and
request.json, including preserved options/delivery/status contracts and the exact
error `role="alert"`. Unknown/cyclic/cross-family inheritance is rejected.
Inheritance adds acceptance obligations, not write permission for preserved files.
Labels are assigned before execution from ownership units, interfaces, scope and
acceptance breadth; they are **not calibrated timing or difficulty claims**.
Small work and single continuous traces stay direct. These tiny cases test
plumbing and routing guards, not swarm efficiency. Their forced-delegation
candidate cases verify execution mechanics and are not pooled with the real
optional-routing workloads.

Coupled cases are **admission controls**, not representative large parallel
workloads. Their apparent file size intentionally differs from their single
ownership unit. Report them by family, separately from positive workload cases;
do not let their cheap runs distort a size-level performance average.

## Offline validation: zero agent/judge spend

Requires Node.js >=22.15.0 and the root lockfile dependencies.

```powershell
npm.cmd run eval:lint
npm.cmd run eval:plan
npm.cmd run eval:oracle
```

These commands default to the ten repository tasks. To explicitly run
the original tiny smoke suite, use:

```powershell
npm.cmd run eval:smoke:lint
npm.cmd run eval:smoke:plan
npm.cmd run eval:smoke:oracle
```

Use installed lockfile dependencies; restore only following a missing-dependency
failure. `lint` validates generated Vally specs and grader registration. `plan` runs the
experiment dry-run only. `oracle` applies known reference patches, executes
visible checks and independently grades the result, then withholds golden
inputs to verify the negative control. Web acceptance runs **Playwright CLI**
against the affected flow in a real Chromium browser.

If Chromium is missing, the failed browser check identifies that prerequisite;
use the project's existing `npx playwright install chromium` setup. Oracle
screenshots show **reference fixtures**, not a live coding agent's work.
Synthetic ATIF records are explicitly labeled and never become benchmark
performance evidence. `oracle` uses the separate generated `oracle.yaml` with
unchanged acceptance/protocol/measurement graders, **not** the live integrity gate:
Vally 0.21.0 ATIF import discards activation content. It cannot attest actual skill
selection or native delegation. Focused tests replay native SDK event shapes through
the pinned `CopilotAdapter` to check those predicates; no model is called.
Vally scratch directories for these commands are placed under `.generated/runtime`.

The CLI deliberately supports only prepare/lint/oracle/plan/report. It does not
expose a paid `eval`, experiment execution or LLM `compare` entry point. Direct
use of Vally's authenticated executor still requires a separately approved
task set, models, repeat count, concurrency and spend ceiling. The separate
[campaign runner](#campaign-runner) is the only paid path, and it starts only
from an explicit spec that records that approval.

## Controlled comparisons

Preparation produces an ignored `.generated/` tree: starting workspaces, exact
golden patches, synthetic oracle trajectories and an experiment spec. Both arms
use the same fixtures, requests, checks, timeout and fresh Vally/Copilot SDK
sessions. Only the declared workflow/profile inputs may differ.

Frozen workflow inputs and source revisions are recorded in
[workflows/manifest.json](workflows/manifest.json). These copies avoid dependence
on an unmerged/deleted branch or a mutable user's installed plugin. Update the
snapshot bytes and recorded source revisions together for a new experiment.
Canonical LF source-tree hashes are verified before generation or grading. A
changed common baseline, strategy or quality contract creates a new cohort through
the bound input digests; never pool its results with an earlier frozen cohort.
The v2 transformation
keeps the frozen source bytes unchanged and creates per-arm, content-addressed
skill directory/frontmatter names, rewriting bundled sibling Markdown links.
`.workloom/workflow.json` names the selected arm and exact entry skill. The initial
prompt requires that skill's activation, never bare ambient `implement`.
All transformed file hashes, arm bindings and transformation version participate
in the workflow-set digest; generated provenance records source and transformed
identities separately. Exact current source revisions and trees are in the
manifest, rather than a mutable installed skill. Shared boundary guidance is an
explicit, hashed fixture input. Common owner-policy updates refresh the baseline
alongside the strategy snapshots rather than becoming a treatment-only difference.
Profiles are bounded and never grant tool permissions.

The host assigns an implementation/checking job to every arm. The outer
controller owns planning, checkout preparation and any production publication;
trial agents must not restart that pipeline or create GitHub issues. The measured
phase includes source edits, focused/functional checks, self-review and the final
protected benchmark gate. It does not measure end-to-end production GitHub
delivery time or establish that a model followed unexercised publication rules.

### Advisor and cheaper-root arms

Two more arms invert the swarm direction. Both run on a cheaper **root** model
resolved from the live catalog by `profiles/executor.json` (the latest `luna`
family at `high`) through Vally's `/defaults/model` variant override:

| Arm | Root | Workflow | Delegation |
|---|---|---|---|
| `direct` | session default (`gpt-6.2-sol`) | baseline `implement` + `test-plan` | none |
| `auto` | session default | candidate + `swarm` | optional independent native workers; direct fallback is valid |
| `fast` | session default | candidate + `swarm` with `profiles/fast.json` (`priority: time`) | fast-lane fan-out of disjoint owners on separable work |
| `advisor` | cheaper executor | advisor snapshot (`implement` + `test-plan` + `advisor`, entry `advisor`) | zero or more bounded, read-only advisor consults |
| `luna` | cheaper executor | baseline (control) | none |
| `mai` | exact `mai-code-2` at `high` from `profiles/mai.json` | same baseline as `luna` | none |

The advisor snapshot is frozen from the advisor PR at the `advisor` side of the
manifest. `profiles/advisor.json` stages `.workloom/advisor.json` (default
`sol`/`high`, at most 3 consults) and is part of the workflow-set digest. The
executor admits only tasks whose prompt starts `Advisor consult: <id>
(<checkpoint>).` at the exact advisor model/effort resolved from the prepared
catalog. Protocol and integrity require at most the budgeted consults, the
advisor contract on every task, no edit tools in advisor subagents and the
advisor entry activation. A completed task may use zero consults; task size does
not mandate another reviewer. The `luna` control may not delegate. Compare a
treatment with `--treatment advisor` (or `luna`); root-model drift is checked
within each arm because these roots intentionally differ from `direct`.
The optional `mai` arm is generated only when that exact model is in the live
catalog (or as an explicitly offline placeholder for linting); it never silently
falls back to Luna or `mai-code-2-flash`. Both self-executing controls have worker
dispatch disabled and share identical baseline skill bytes, tasks and checks.

For a model comparison, prepare a campaign with `arms: ["luna", "mai"]` and
counterbalanced repetitions, then select the baseline explicitly for judging
and reporting:

```powershell
npm.cmd run eval:campaign -- quality <campaign-dir> --baseline luna --judge on --max-judge-credits 160
npm.cmd run eval:campaign -- report <campaign-dir> --baseline luna --treatment mai --minimum-pairs 2
```

Reports retain actual arm/model names and label ratios as MAI over Luna; they
never relabel a Luna trial as `direct`/Sol. The same quality floors and behavioral
challenges apply. Matching Luna does not establish matching Sol. Judge spend is
reported separately, including prior judgments if the baseline/model is changed.

Vally's supported `environment.env.COPILOT_HOME_SETTINGS_JSON: '{}'` explicitly
creates an empty session config home even if the host isolation opt-out is set.
The offline wrapper also clears `EVALUATE_USE_HOST_COPILOT_HOME`. No guessed SDK
flags, host plugin installs, SDK fork, or second executor are used.

No ambient interactive conversation is used as one arm's coordinator. That
would recreate the earlier context/cost confound. Workflow costs include the
fresh controller, every worker, compaction and retries captured in the same
trajectory; benchmark setup and grader/judge costs remain separate.

## Native SDK completion and model binding

The opt-in `workloom-copilot-sdk` executor uses the pinned SDK's native
Autopilot send mode. It does not treat an interactive controller's waiting
turn as completion, introduce a polling loop, or spawn another coordinator.
Native background workers must settle before the controller result is returned.
Failures, cancellation and reported model mismatches abort rather than replay.
A task call the native tool rejects before any worker starts (for example a
missing required argument) is a recoverable tool error: it is recorded in
`metadata.rejectedTaskCalls`, excluded from delegation counts and telemetry
coverage, and the controller may correct the call; a launched task's failure
stays terminal.
The original deadline and any caller-supplied session credit limits remain in force.
The session mode is explicitly configured and read back before the first send;
message metadata alone is not proof. An unexpected controller model switch or
interactive confirmation blocks setup rather than silently changing the model.

An authorized live preparer obtains `CopilotClient.listModels()`, normalizes it
with `normalizeModelCatalog`, then calls `prepareRepositories({ modelCatalog })`
from `repositories.mjs`. The older `prepare({ modelCatalog })` entry point in
`prepare.mjs` deliberately remains the synthetic smoke bank for compatibility;
it must not be used as representative performance evidence.
Preparation stages that catalog as `.workloom/model-catalog.json` and binds its
digest in every stimulus. The executor compares it with its actual client's
catalog before model execution: every prepared model must still be live, and a
host addition is tolerated only when it leaves every role selection unchanged.
It also checks each scoped role request before
native admission. The default offline catalog is deliberately unverified:
offline commands still run without model requests, while an accidental live
execution cannot use that placeholder.

Default clients use the SDK-bundled compatible runtime instead of an inherited
`COPILOT_CLI_PATH` override; an explicitly supplied client factory remains owned
by its caller. Authentication and credit caps are not granted by this executor.
Reuse only the approved identity and keep credentials out of fixture files.

Integrity records retain full frozen-source hashes separately from activation
hashes. SDK `skill.invoked.content` contains the Markdown body with frontmatter
removed and leading whitespace trimmed, preserving its trailing newline.
Compare that exact emitted body; never trim observed content to hide changes.
Worker startup/configuration/completion/failure events are retained alongside
actual worker usage. A startup receipt is not execution, a cancelled completion
is not success, and missing usage remains unknown. On execution failure,
`error.partialTrajectory` retains captured evidence without a passing result.

Use an initial one-pair-per-case screening **only after budget approval**.
Confirm results with repeated paired runs before an adoption conclusion. The
reporter defaults to three pairs per case as a readiness floor, not statistical
confidence. Do not report p95/significance from a handful of runs. Alternate or
randomize variant order and keep failures, skipped, blocked and timed-out runs.
The offline definitions use one run and one execution worker. Neither a
12-trial real-bank screen nor a 24-trial smoke screen is authorized by preparing
or planning it. A paid batch needs its own approved task/repetition/model/spend
scope and fresh workspaces; repeated roots must not reuse mutated trial trees.

## Gates and measurements

| Category | Measurement | Interpretation |
|---|---|---|
| Must hold | Independent API/CLI/browser acceptance and preserved behavior | Every required scenario passes; own smoke tests are not acceptance |
| Must hold | Protected instrumentation, no observed forbidden actions, small/coupled direct routing | Real tasks discover their edit scope; violations fail regardless of speed/cost |
| Must hold | Actual controller entry activation and every activated skill's name, workspace path and content hash match the selected frozen arm | Catalog names, source-request declarations and summaries are not activation evidence; ambient/plugin/wrong-arm/missing-content activation fails closed |
| Must hold | Candidate eligible independent work activates its bound swarm and observes successful controller native task admission plus worker-scoped execution events | Small/coupled controls and the baseline stay direct; missing, simulated or nested delegation invalidates the treatment |
| Must hold | One passing full check of the final input fingerprint, no worker full suite | Changed inputs invalidate a pass; fixture instrumentation is protected |
| Evidence gate | Complete token/cost events, matched tool outcomes, worker coverage, same fresh-context/fixture identity | Missing data blocks an efficiency conclusion, never becomes zero |
| Optimize | End-to-end trial wall time; agent wall time and non-agent overhead separately | Trial time includes setup/execution/grading; subtraction is not a precise phase profiler |
| Optimize | Total reported AI credits, by controller/agent/model | Do not claim savings from workers while omitting the controller |
| Diagnose | Input/output/cache tokens, inference/tool calls, max input per call, compactions | Cached subsets are already in input; reasoning is already in output |
| Diagnose | Captured check duration, first-check latency, full-suite runs and repeated passing fingerprints | A repeat is not automatically useless if policy requires a fresh check |
| Diagnose | Failed/unknown tool outcomes and timed tool concurrency | Unknown results are not success; timed tool concurrency is not agent-lifetime concurrency |
| Reliability | Per-task paired outcomes, all-repeat pass behavior and observed ranges | No dropped failures or aggregate score that hides a quality regression |

Vally 0.21's normalized token events do **not** expose reasoning-token counts or
agent-lifetime concurrency, so those fields remain null. Model/effort requests
are not provider attestations. Imported ATIF must use strict explicit tool
results and instance-aware subagent identity; same-named workers and repeated
references must not double-count tokens.

Check logs in the workspace are not trusted on their own. A qualifying full
check must have a matching successful shell tool result containing the protected
wrapper's final `WORKLOOM_CHECK_RECEIPT`, with the current source fingerprint.
Use the standalone `node checks.mjs full` command. Oracle trajectories carry
explicitly synthetic receipts; real evals require actual runtime tool evidence.
That command applies only to the smoke fixtures. Real repository trials run
`node .benchmark/check.mjs full`, which fingerprints the full product tree and
executes its existing Node tests. It prints only the TAP summary and failing
test blocks (plus stderr on failure): a fixed verbose gate would otherwise
inflate every remaining controller turn equally for both arms. Its own
`.benchmark/last-check.json` receipt is harness-owned output, not an agent scope
violation. Immutable workflow/dependency/benchmark inputs are protected
separately; editing them cannot be hidden by that exclusion.

`workloom-metrics` records measurements, not a performance-success score.
Incomplete metrics can coexist with a valid quality result; the paired reporter
then returns **inconclusive**. Provider-labelled cost must be complete and
consistent before conversion from nano-AIU to AI credits, including each agent's
reported subtotal. A native task without worker usage cannot qualify as complete
telemetry even when Vally does not attach `launchedAgentIds`. No dollar estimates.

## Pareto reporting

```powershell
npm.cmd run eval:report -- <experiment-results-directory> 3
npm.cmd run eval:report -- <experiment-results-directory> 3 --treatment advisor
```

Reports default to the real bank; append `--suite smoke` for historical synthetic
records. Case IDs, bank/fixture hashes and exact execution inputs keep the suites
separate. Do not compare real-task timings to the earlier tiny pilot.
Root-model identity comes from controller-scoped inference usage: Vally's
trajectory metadata can name a worker's model after delegation.
The reporter reads Vally `trial-result` JSONL records, pairs by run/case/trial,
and retains failed/skipped/time-limited outcomes. It checks fixture/bank identity
and distinct sessions and rejects model/context drift or oracle/mock data.
The reporter independently rechecks actual activation and candidate delegation
against current pinned inputs rather than trusting a stale passing grader result.
It also requires the live integrity gate to pass. Per-case median time/credit ratios are reported only with complete qualifying
pairs. A candidate quality regression cannot be hidden by other wins. A behavioral
regression is attributed only to a pair with valid treatments; absent treatment
attestation (including a missing trajectory on failure) remains inconclusive,
with the failed status and measured costs retained.

A Pareto improvement requires preserved quality plus no time/credit regression,
with at least one improvement. Cheaper-but-slower is a **tradeoff**, not an
unqualified win or loss; the output preserves both measurements. Overall
improvement is withheld when any case is unqualified or regresses.

Vally's built-in `compare` uses a paid LLM judge. It is intentionally not called
here; objective acceptance and measured deltas are the default evidence. The
campaign runner's opt-in `quality --judge on` adds a blinded, budget-capped
pairwise review (see [Quality alongside speed and cost](#quality-alongside-speed-and-cost)).

## Campaign runner

`evals/workloom/campaign/` reruns an **approved** matched multi-arm comparison
after a product update. Dedicate a clean checkout to the campaign. Trials use
its pinned HEAD, runner and `.generated` inputs, so do not run `eval:*`
preparation in it while a campaign is open.

```powershell
npm.cmd run eval:campaign -- prepare spec.json --out <campaign-dir>
npm.cmd run eval:campaign -- run <campaign-dir>
npm.cmd run eval:campaign -- status <campaign-dir>
npm.cmd run eval:campaign -- reconcile <campaign-dir> --sequence 12 --as excluded --reserve 25 --note "..."
npm.cmd run eval:campaign -- report <campaign-dir>
```

The spec is `{ cases, arms, replicates, timeout, sessionAiCredits,
ceilingAiCredits, reservedAiCredits, authorization, notes }`, plus optional
`stallMinutes` (default 15) and `minimumRemainingAiCredits` (default 30).
`reservedAiCredits` is earlier spend and reservations under the same ceiling.

- **prepare** records the clean HEAD and lists the live model catalog through
  this checkout's SDK and the current identity's existing `gh` credential. It
  creates no session and sends no model request. It writes per-case YAML and
  `run-manifest.json`: replicate-major trials, a Vally run ID and workspace
  root per replicate, arm order rotated per replicate and case, and each arm's
  live root model. Workspaces must be fresh and outside the checkout.
- **run** executes trials one at a time through the Vally CLI and the
  `workloom-campaign` executor. It re-checks the pinned clean HEAD before each
  trial. Create `.pause-campaign` in the campaign directory to stop before the
  next trial; delete it and run again to resume. Any failure halts the
  campaign. Nothing is retried automatically.
- The executor admits only the exact next trial, arm and frozen binding while
  the ceiling minus reservations minus known spend stays above the minimum.
  Each session is capped at `min(sessionAiCredits, remaining)`. A controller
  root model other than the arm's halts the campaign. `heartbeat.json` tracks
  session events. A turn without any event for `stallMinutes` is aborted and
  recorded as `infrastructure-stall` with its partial credits.
- **reconcile** clears a halt and appends an audit record. `failed` counts
  trial N as its arm's failure and continues at N+1, for example after a Vally
  timeout. `excluded` keeps its credits charged, moves its results to
  `excluded-runs/`, renames its log and deletes its workspace slot so it reruns.
  `--reserve` adds uncertain spend to the reservations.
- **report** pairs this campaign's results against `direct` for each other arm
  or `--treatment`. **costs** writes `cost-breakdown.json` by tool category.

Campaign state holds private trajectories. Keep it outside the repository or
under the ignored `.generated` tree.

### Quality alongside speed and cost

Passing the acceptance tests says the task was completed, not that the result
is as good as Sol alone would have produced. `quality` scores finished trials
into `<campaign-dir>/quality.json`. Policy 3 reports executable contract results
separately from advisory model review. It is cached by each workspace's
fingerprint and trusted test inputs. Judge evidence also binds the policy version,
model and effort. A changed policy requires preserving the old cache under another
name and rescoring; a report rechecks workspace fingerprints before using scores:

```powershell
npm.cmd run eval:campaign -- quality <campaign-dir>                      # objective signals and trusted suite
npm.cmd run eval:campaign -- quality <campaign-dir> --judge on --max-judge-credits 200
npm.cmd run eval:campaign -- report <campaign-dir>                       # adds a quality block per arm
```

- **Objective signals (no model spend).** Each final workspace is compared with its
  pinned starting commit; benchmark instrumentation is excluded. The signals:
  - changed files and lines;
  - the source size relative to the reference patch;
  - source files the reference never touched;
  - a docs gap, where the reference updated docs and the agent did not;
  - added debris lines (TODO, FIXME, `debugger`) and stray files;
  - test files touched;
  - the final gate receipt, and whether it is fresh for the final tree.
- **Trusted suite (`--suite on`, default).** Runs the reference commit's complete
  `tests/` directory against a mirror of each workspace, never the workspace itself,
  catching regressions outside the acceptance subset and any weakened agent tests.
  It takes about 30 seconds per trial. Two additional quality challenges run
  for the applicable tasks, from outside the agent workspace:
  - `sheet-calc`: all 676 ordered pairs in a 26-value single-line CSV domain,
    at three anchors (including the last sheet row/column), plus isolated
    malformed records and five nonblank overflow types. It checks
    typed round-trips, quoting, blank-versus-empty preservation and exact errors.
    It also checks all 864 type/error/comparison combinations, competing
    validation errors, scalar/reference composition and a declared resource
    workload: sparse A1:ZZZ9999 aggregation plus a 9999-cell dependency chain in a
    child with 128 MiB V8 old-space and a 10-second wall deadline.
  - `task-graph`: all 64 forward DAGs on four ordered nodes, all 16 duration
    vectors with durations 1 or 2, and worker counts 1-3 (3,072 schedules);
    plus every failing-root/skipped-node pair on those DAGs (1,024 schedules).
    It checks dependency ordering, worker exclusivity, completion, permutation
    stability, cancellation closure and skip/fail precedence, plus the required
    public tokenizer, prototype-named dictionary keys, original-pattern diagnostics,
    large finite integer serialization, representable interpolation-created padding,
    literal interpolation through parse/format, and Gantt width.
  These are exhaustive only within those finite domains, not exhaustive tests
  of either product. References pass; nineteen deliberate behavior mutations fail.
  They are frozen before new campaigns, so they cannot be tuned to favor an arm.
  After the MAI/Luna screen, confirmed findings strengthened canonical CSV
  quoting and all 24 four-task Taskfile round-trip orders. The CSV reference was
  corrected at `87b3968` to match the already-written quoting rule. These later
  additions are not retroactively called part of the frozen MAI/Luna scoring;
  that run retains its original harness revision and separate reproductions.
  Reference `b9b14d3` subsequently fixes sparse range evaluation for the declared
  capped full-range workload while preserving the original public array behavior.
  Policy 3 removes the ambiguous paired-row CSV recovery oracle: only isolated
  malformed records with unambiguous EOF are added to the hard boundary checks.
  The existing public CSV cases remain normative; no wider dialect is inferred.
- **Visible working contracts.** For sheet-calc and task-graph, the same boundary
  file is staged as an additional immutable public acceptance test and used by
  trusted grading from a separate copy. Both models receive the same concise
  quality protocol in REQUEST.md. Tokenizer result shape and resource limits are
  explicit rather than hidden assumptions. Probe bytes, names and guidance are
  bound into the bank digest. This teaches the acceptance bar; it does not claim
  hidden-test generalization or isolate the effect of guidance from historical runs.
- **Blind pairwise judge (`--judge on`, opt-in and paid).** Each treatment trial is
  compared with its matched direct trial, same case and replicate:
  - The request, verified automated receipts and both product diffs go to a tool-less session that returns
    structured output only, in a seeded A/B order. Arm names never appear.
  - The judge scores correctness beyond the tests, requirement fidelity, design,
    tests and hygiene from 1 to 5, names a preferred change, and states a confidence
    and the main risk in each.
  - The default model is `claude-sonnet-5.5`, a different family from the Sol and
    Luna arms under test. Measured costs per judgment were about 16 credits for
    Sonnet, 8 for Sol and 32 for Opus.
  - Judging admits a call only while spend is below `--max-judge-credits`
    (default 300), metered from session AI-unit checkpoints. This is postpaid:
    the last admitted call can exceed the limit. Reserve that uncertainty in
    the overall campaign allowance. Missing metering stops further requests.
  - Judging follows the rotated trial order rather than consuming the whole
    budget on one arm first. Missing or low-confidence review remains inconclusive.

`report` then shows, per arm and case:
- median minutes, credits and input/output tokens next to direct;
- instrumented check duration, full-suite runs and duplicate passing checks
  when receipts exist (missing telemetry stays unknown, not zero; first
  instrumented check is not necessarily the first focused check);
- objective aggregates;
- the mean judged delta per criterion;
- observed passes/failures by boundary group;
- a **functional verdict** and a separate **reviewer verdict**.

Policy 3 rules are fixed before comparison:
- A failed executable requirement is not compensated by model scores. Observed
  acceptance/protocol/integrity or trusted-suite regressions remain `worse`.
- `observed-functional-parity` requires every planned output on both arms to
  pass current gates, the trusted suite and every declared boundary group.
  It means parity on this finite acceptance bar, not universal code quality.
- Model scores retain the 1-5 rubric, criterion deltas and floors as diagnostics,
  but cannot manufacture a functional failure. Confident concerns yield
  `review-required`; low-confidence or incomplete review is `inconclusive`.
  Complete review with no material concerns permits only `sampled-quality-parity`,
  never a statistical equivalence or superiority claim.
- Missing/stale results, interrupted suites or absent boundary groups remain
  `incomplete`. A judge budget limit does not erase executable evidence.

Size and test counts are diagnostic signals, never quality scores by themselves.
Do not pool policy 3 trials with older cohorts: requests, public boundary inputs
and quality policy changed. Preserve old reports and disclose their limitations.

## Integrity and limits

The **24 historical v1 screening trials are invalid treatment evidence**:
both declared arms activated identical host-installed `implement` content and
neither delegated. Their requests also omitted inherited contracts and exact alert
semantics. Preserve their raw results and diagnoses; do not relabel, regenerate,
pool them with v2, or derive workflow savings from them. The reporter exposes
their missing/stale integrity qualification while retaining available measurements.
The owner's independent product fixes are copied only into the frozen candidate;
they are not benchmark-proven by their owner-reported product tests.

Use [Vally's oracle](https://microsoft.github.io/vally/reference/cli/oracle/) and
[trajectory contract](https://microsoft.github.io/vally/reference/trajectory-format/)
as the authoritative integration references.

Keep grader/solution sources outside agent-visible inputs. Local workspace
separation and scope checks are not a security sandbox; choose an appropriate
isolating backend before evaluating untrusted agents/code. Full trajectories
and workspace patches may contain private data: keep them out of commits and
public reports. The summary emits bounded measurements, not raw transcripts,
reasoning, tool payloads or credentials.

Offline success verifies the **harness and reference solutions** only. It does
not establish live Workloom quality, speed, cost or a universal small/medium/
large crossover. No production effects, plugin install, PR merge or automatic
benchmark loop are part of this foundation.
Live SDK activation, host worker admission, and end-to-end candidate product
behavior remain unverified until separately authorized paid trials; a valid
dry-run or synthetic native-event test is not evidence that a model selected
either arm. The standalone live integrity gate has no oracle/ATIF exemption.
