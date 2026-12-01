# task-graph

A deterministic build/task orchestrator simulator: a Taskfile parser with
variable interpolation, dependency-graph validation and ordering, glob matching
against a file manifest, cache-based staleness and change impact, a
multi-worker schedule simulator with failures, DOT/JSON/Gantt exports, a
canonical formatter and a local CLI. Nothing runs commands or touches the file
system beyond reading the files you name; every rule below is part of the
contract.

```text
npm run task-graph -- <command> <taskfile> [targets...] [options]
```

## Modules

| Module | Exports |
|---|---|
| `parse.mjs` | `parseTaskfile`, `tokenize`, `TaskfileError`, `TASK_KEYS`, `TASK_NAME`, `VAR_NAME` |
| `graph.mjs` | `validateGraph`, `findCycle`, `topoOrder`, `selectTargets`, `dependentsOf`, `upstreamOf`, `stages`, `summarize`, `byName`, `compareTasks` |
| `glob.mjs` | `normalizePath`, `expandBraces`, `createMatcher`, `matchGlob`, `expandGlobs` |
| `stale.mjs` | `parseManifest`, `parseCache`, `matchFiles`, `taskDigests`, `buildCache`, `classify`, `formatStatus`, `rootCauses`, `affected`, `REASONS` |
| `schedule.mjs` | `schedule`, `criticalPath`, `ranks` |
| `export.mjs` | `toDot`, `toPlan`, `toJson`, `toGantt`, `toTaskfile` |
| `cli.mjs` | the command-line entry point |

Names are compared in ordinal (UTF-16 code unit) order everywhere, as with
JavaScript's `<` on strings (so `Z` sorts before `a`); "sorted" below always
means that order.

## Taskfiles

Taskfiles are UTF-8 text (LF or CRLF, optional BOM). Every line is trimmed.
Blank lines and lines starting with `#` or `;` are comments; there are no
trailing comments, so `#` inside a value is literal.

- A section header is a line starting with `[` and ending with `]`. Its trimmed
  inner text is either `vars` or `task NAME` (`task`, whitespace, name).
- Every other line is an entry `key = value`, split at the first `=`; key and
  value are trimmed (`cmd = a=b` has the value `a=b`).
- Variable names match `^[A-Za-z_][A-Za-z0-9_]*$`; task names match
  `^[A-Za-z_][A-Za-z0-9_.-]*$`. Several `[vars]` sections are allowed.
- Task keys: `deps`, `inputs`, `outputs`, `tags` (comma lists), `cmd`
  (string, default empty), `duration` (positive integer without leading zeros,
  default `1`) and `priority` (integer without leading zeros, `-0` rejected,
  default `0`).
- Lists are split at commas that are outside braces (so `src/*.{c,h}` stays a
  single item), each item is trimmed, and empty items are dropped. Order and
  duplicates are kept as written.

`parseTaskfile(text, { vars })` returns `{ vars, tasks }`: `vars` maps every
variable to its resolved value and `tasks` lists, in file order,
`{ name, deps, inputs, outputs, cmd, duration, priority, tags }`.

### Interpolation

Every task value and every `[vars]` value is interpolated before it is split
or checked:

- `$$` is a literal `$`; `${name}` inserts the resolved value of a variable.
- Substituted text is never rescanned: a variable whose value is `$${x}`
  resolves to the literal text `${x}`.
- Variables may reference other variables at any depth. Values interpolate
  before lists split, so a variable `a, b` expands into two list items.
- Caller overrides (`{ vars: { name: value } }`, or `--var name=value`) replace
  a file definition of the same name, or add a new variable, and are used
  verbatim (never interpolated). A replaced file definition is not checked at
  all.

### Errors

Parsing collects every problem and throws `TaskfileError`, whose `errors`
array holds messages `line N: MESSAGE` (and whose `message` joins them with
`\n`). Messages are sorted by line number; messages on the same line keep the
order structure/syntax, undefined variables, cycles.

| Message | When |
|---|---|
| `invalid section header` | a line starts with `[` but does not end with `]` |
| `unknown section 'INNER'` | a header that is neither `vars` nor `task ...` |
| `invalid task name 'NAME'` | the header name is empty or does not match the name pattern |
| `duplicate task 'NAME'` | a second section for the same task |
| `entry outside a section` | an entry before the first header |
| `expected 'key = value'` | an entry without `=` |
| `invalid variable name 'KEY'` | a `[vars]` key that does not match the pattern |
| `duplicate variable 'KEY'` | a variable defined twice in the file |
| `unknown key 'KEY'` | a task key outside the list above |
| `duplicate key 'KEY'` | a task key given twice (the second is ignored) |
| `duration must be a positive integer` | after interpolation |
| `priority must be an integer` | after interpolation |
| `stray '$'` | a `$` not followed by `$` or `{` (including at the end) |
| `unterminated variable reference` | `${` without a later `}` |
| `invalid variable reference '${TEXT}'` | the text up to the first `}` is not a variable name |
| `undefined variable 'NAME'` | once per name per line, in order of first appearance |
| `variable cycle a -> b -> a` | see below |

The final message, without a line number, is `taskfile has no tasks` when no
task section was accepted. Entries under an invalid, unknown or duplicate
header are ignored. A value reports only its first syntax error and nothing
else. A value that references a broken variable (one with a syntax error, an
undefined reference or on a cycle) reports nothing more, and neither does a
`duration` or `priority` value that could not be interpolated.

Cycles: variables are resolved in definition order (file variables in file
order, then override-only variables), each walking its references depth-first
in order of appearance and resolving each variable once. A reference to a
variable already on the current walk is a cycle, reported at the definition
line of that variable as the walk from it back to itself. For `top = ${b}`,
`a = ${b}`, `b = ${c}${a}`, `c = x`, resolving `top` walks to `b`, which
resolves `c` and then walks to `a`; the reference from `a` back to `b` closes
the cycle, reported once at the line of `b` as `variable cycle b -> a -> b`.
`top`, `a` and `b` are then broken and report nothing more. A self-reference
reports `variable cycle self -> self`.

## Dependency graph

- `validateGraph(tasks)` returns messages for each task in order, checking each
  dependency occurrence in order: a dependency already listed by the task gives
  `task 'A' lists dependency 'B' more than once` (once per name); otherwise
  `task 'A' depends on itself` or `task 'A' depends on unknown task 'B'`.
- `findCycle(tasks)` returns `null` or a closed path such as `['b', 'c', 'd',
  'b']`, read "b depends on c, c depends on d, d depends on b". It visits tasks
  in sorted order, walking dependencies depth-first in sorted order (unknown
  dependencies ignored); the first dependency that is on the current walk
  closes the cycle, which is then rotated to start (and end) at its smallest
  name. A self-dependency is `['a', 'a']`.
- `topoOrder(tasks)` repeatedly emits, among the tasks whose dependencies are
  all emitted, the one with the highest `priority`, ties broken by name.
  Priority never propagates to dependencies. On a cycle it throws
  `dependency cycle ...` with the `findCycle` path.
- `selectTargets(tasks, targets)` returns the targets plus all their transitive
  dependencies, in the original task order; no targets means every task. A
  target `@tag` selects every task carrying that tag. Errors:
  `unknown task 'NAME'` and `no task has tag 'TAG'` (first failing target).
- `dependentsOf(tasks, name)` lists the tasks that directly depend on `name`;
  `upstreamOf(tasks, name)` lists all transitive dependencies (both sorted).
- `stages(tasks)` groups tasks by depth: stage 0 has no dependencies, any other
  task sits one stage after its deepest dependency; each stage is sorted.
- `summarize(tasks)` returns `{ tasks, edges, roots, leaves, stages, width }`:
  the task count, the number of dependency entries, the tasks without
  dependencies, the tasks no task depends on, the number of stages and the size
  of the largest stage.

## Globs and paths

`normalizePath` turns `\` into `/`, drops empty and `.` segments, resolves
`x/..` (a leading `..` that cannot be resolved is kept) and so removes leading,
trailing and repeated slashes: `.\src\\a\.\b.js` is `src/a/b.js`,
`a/b/../../..` is `..`.

Patterns are first brace-expanded, then each expansion is normalized like a
path and matched against the normalized path, case-sensitively:

- `expandBraces` expands the first top-level `{...}` group into its
  comma-separated alternatives (nested groups and empty alternatives allowed),
  in order, recursively: `src/{a,b}/*.{js,ts}` gives `src/a/*.js`, `src/a/*.ts`,
  `src/b/*.js`, `src/b/*.ts`. Unbalanced braces throw
  `invalid pattern 'PATTERN': unbalanced braces`.
- `*` matches any run (possibly empty) of characters other than `/`; `?`
  matches exactly one Unicode code point other than `/`. Dot files are not
  special.
- A segment that is exactly `**` matches zero or more whole segments:
  `a/**/b` matches `a/b` and `a/x/y/b`, `dist/**` matches `dist` and everything
  below it, `**` matches every path. Inside a longer segment, `**` acts like `*`.
- Every other character, including `[`, `]`, `(`, `+` and `.`, is literal;
  there is no escape syntax.
- `matchGlob(pattern, path)` tests one pattern; `createMatcher(pattern)`
  returns the equivalent predicate.
- `expandGlobs(patterns, paths)` returns the sorted, de-duplicated normalized
  paths that match at least one pattern and no negated pattern; a pattern
  starting with `!` is negated wherever it appears in the list.

## Manifests, caches and staleness

A manifest lists the current files in the `sha256sum` layout: one
`<hash> <path>` per line, split at the first run of whitespace, so paths may
contain spaces. Blank lines and lines starting with `#` are ignored, BOM and
CRLF are accepted, paths are normalized, and hashes are opaque strings
compared exactly. `parseManifest` returns `{ path: hash }` and throws
`manifest line N: expected '<hash> <path>'` (no path, or a path that
normalizes to nothing) or `manifest line N: duplicate path 'PATH'`.

A cache records the digests of each task's last successful run:

```json
{ "version": 1, "tasks": { "build": { "inputs": "<sha256 hex>", "outputs": "<sha256 hex>" } } }
```

`parseCache` throws `invalid cache: not JSON`, `invalid cache: expected
version 1`, `invalid cache: tasks must be an object` or `invalid cache: entry
'NAME' needs string inputs and outputs`. Entries for unknown tasks are ignored.

`matchFiles(task, files)` returns `{ inputs, outputs }`, the `expandGlobs` of
the task patterns over the manifest paths. `taskDigests(task, files)` returns
`{ inputs, outputs }` as lowercase SHA-256 hex digests of UTF-8 text:

- inputs: `cmd <cmd>\n` followed by `<hash> <path>\n` for every matched input;
- outputs: `<hash> <path>\n` for every matched output (the digest of the empty
  string when nothing matches).

`buildCache(tasks, files)` returns a version 1 cache with every task's current
digests, keyed in sorted order. `classify(tasks, files, cache)` returns, in
`topoOrder`, `{ task, status, reason, via }` where `status` is `stale` or
`up-to-date`. A task's own reason is the first that applies:

1. `missing-cache`: the cache has no entry for the task;
2. `inputs-changed`: the cached inputs digest differs;
3. `outputs-missing`: some non-negated output pattern matches no manifest path;
4. `outputs-changed`: the cached outputs digest differs.

A task without an own reason is `dependency-stale` when any direct dependency
is stale; `via` then lists those dependencies sorted (it is empty otherwise),
so staleness propagates through the whole downstream graph. `reason` is `null`
for up-to-date tasks. `formatStatus` renders `up-to-date`, `stale REASON` or
`stale dependency-stale via a, b`.

`rootCauses(results, name)` traces a `classify` result back to the stale tasks
that have a reason of their own: an up-to-date task has none, a task with an
own reason is its own cause, and a `dependency-stale` task collects the causes
of every task in its `via` list. It returns those result objects once each,
sorted by task name.

`affected(tasks, changedPaths)` needs no manifest or cache: in `topoOrder`, a
task is affected when `expandGlobs(task.inputs, changedPaths)` is non-empty
(those are its `files`) or when any direct dependency is affected (those,
sorted, are its `via`). It returns `{ task, files, via }` for the affected
tasks only; outputs are not considered.

## Scheduling

`schedule(tasks, { workers = 1, skip = [], fail = [] })` simulates integer time
from 0 on workers numbered from 1 and returns
`{ workers, timeline, skipped, failed, cancelled, makespan }`. `workers` must be
a positive integer (`RangeError: workers must be a positive integer`); the
graph must be valid and acyclic.

1. The rank of a task is its duration plus the largest rank among the tasks
   that depend on it (its longest chain to the end of the graph); skipped tasks
   count as duration 0. `ranks(tasks, { skip })` returns `{ name: rank }`.
   Failures never change ranks.
2. At each event time, tasks ending at that time finish first and free their
   workers; a task named in `fail` fails instead of finishing. Then, in
   topological order, every waiting task with a failed or cancelled dependency
   is cancelled (it never starts), and every skipped task (named in `skip`)
   whose dependencies have all finished finishes instantly, without a worker.
3. Ready tasks (all dependencies finished) are started in order of priority
   descending, rank descending, then name, each on the lowest-numbered free
   worker, until no worker is free. A task runs from `start` to
   `start + duration` without interruption, even when it is going to fail.
4. Time advances to the next end time.

`timeline` holds `{ task, worker, start, end }` sorted by `start`, then
`worker`, failed runs included; `skipped`, `failed` and `cancelled` hold task
names sorted. Skipping wins over failing (a skipped task never runs, so it
cannot fail); a skipped or failing task that is cancelled is listed only in
`cancelled`. `makespan` is the latest end (0 when nothing runs).

`criticalPath(tasks, { skip })` returns `{ tasks, length }`, independent of
workers: a task's finish is its duration plus the latest finish among its
dependencies. The path ends at the task with the latest finish and walks back
through the dependency with the latest finish, both ties broken by the smallest
name; `length` is the end task's finish. Skipped tasks have duration 0 and are
left out of `tasks`; an empty graph gives `{ tasks: [], length: 0 }`.

Worked example (diamond `a`(3) <- `b`(2), `c`(4) <- `d`(1), two workers): ranks
are d=1, b=3, c=5, a=8; `a` runs 0-3 on w1; at 3 `c` (rank 5) takes w1 (3-7)
and `b` takes w2 (3-5); `d` runs 7-8 on w1; makespan 8; the critical path is
`a -> c -> d`, length 8.

## Exports

`toDot(tasks, { critical = [] })` writes (LF, final newline):

```dot
digraph tasks {
  rankdir=LR;
  node [shape=box];
  "a" [label="a (3)"];
  "b" [label="b (2)"];
  "a" -> "b";
}
```

Nodes are sorted by name, labelled `NAME (DURATION)`. Edges point from a
dependency to its dependent and are grouped by dependent in sorted order, then
by dependency in sorted order. Nodes listed in `critical` get `, color=red`
before `];`; an edge between consecutive `critical` entries gets
` [color=red]` before `;`.

`toPlan(tasks)` returns `{ version: 1, order, stages, tasks }` where `order` is
`topoOrder`, `stages` is `stages(tasks)` and `tasks` lists, in that order,
`{ name, deps, dependents, duration, priority, tags, cmd, inputs, outputs }`
(`deps` as written, `dependents` sorted and limited to the given tasks).
`toJson(tasks)` is `JSON.stringify(toPlan(tasks), null, 2)` plus a newline.

`toGantt(result)` draws a `schedule` result as one row per timeline entry, in
timeline order: the task name padded with spaces to the longest name in the
timeline, a space, `wN` padded to the longest worker label, a space, then `|`,
one character per time unit from 0 to the makespan (`#` while the task runs,
`x` while a task named in `result.failed` runs, `.` otherwise) and `|`. Each
row ends with a newline; an empty timeline gives an empty string. The diamond
above on two workers is:

```text
a w1 |###.....|
c w1 |...####.|
b w2 |...##...|
d w1 |.......#|
```

`toTaskfile({ vars, tasks })` writes a canonical Taskfile: a `[vars]` section
with every variable sorted by name (omitted when there are none), then each
task in order as `[task NAME]` followed by its non-default keys in the order
`deps`, `inputs`, `outputs`, `cmd`, `duration`, `priority`, `tags` (lists
joined with `, `). Entries are `key = value`, or `key =` for an empty value;
every `$` is written as `$$`; sections are separated by one blank line and the
text ends with a newline. Parsing the output gives back the same document as
long as no value has surrounding whitespace or line breaks.

## Commands

Every command takes `--var NAME=VALUE` (repeatable, last wins). Optional
`targets` restrict the command to the selected subgraph (`selectTargets`).

| Command | Output (stdout) | Exit codes |
|---|---|---|
| `validate <taskfile>` | `ok tasks=T edges=E roots=R leaves=L stages=S width=W` | 0, 1, 2, 3 |
| `order <taskfile> [targets...]` | one task name per line | 0, 1, 2, 3 |
| `schedule <taskfile> [targets...] [--workers N] [--fail A,B] [--gantt] [--manifest M --cache C]` | `skip NAME` lines, `START-END wW NAME` lines (or Gantt rows), `cancel NAME` lines, `makespan M` | 0, 1, 2, 3 |
| `critical-path <taskfile> [targets...]` | `a -> c -> d` then `length L` | 0, 1, 2, 3 |
| `stale <taskfile> [targets...] --manifest M --cache C` | `NAME: STATUS` lines then `S stale, U up-to-date` | 0, 1, 2, 3, 4 |
| `graph <taskfile> [targets...] [--format dot\|json]` | `toDot` (default) or `toJson` | 0, 1, 2, 3 |
| `explain <taskfile> <task> [--manifest M --cache C]` | detail lines (below) | 0, 1, 2, 3 |
| `fmt <taskfile>` | `toTaskfile` of the parsed Taskfile (overrides included) | 0, 1, 2, 3 |
| `affected <taskfile> [targets...] --changed P,Q` | `NAME: files ...; via ...` lines then `N of M tasks affected` | 0, 1, 2, 3 |

- `validate`: the `summarize` fields of the whole Taskfile, in that order.
- `schedule`: `--workers` defaults to 1. With `--manifest` and `--cache`, the
  tasks `classify` reports up-to-date are skipped. `--fail` takes a
  comma-separated list of task names to fail (names outside the selected
  subgraph have no effect). Output: `skip NAME` lines (sorted), then the
  timeline lines in order, with ` failed` appended for failed tasks, then
  `cancel NAME` lines (sorted), then `makespan M`. `--gantt` replaces the
  timeline lines with the `toGantt` rows.
- `stale`: `STATUS` is `formatStatus`, lines in `classify` order; exit 4 when at
  least one selected task is stale, 0 otherwise.
- `explain` prints `task: NAME`, `cmd: CMD`, `duration: D`, `priority: P`,
  `tags: ...`, `deps: ...` (as written), `dependents: ...`, `upstream: ...`,
  `inputs: ...`, `outputs: ...` and `position: I of N` (1-based place in the
  whole Taskfile's `topoOrder`); lists are joined with `, ` and empty values
  print `(none)`. With `--manifest` and `--cache` it adds `matched inputs: ...`,
  `matched outputs: ...`, `status: STATUS` and `causes: ...`, the
  `rootCauses` written as `NAME (REASON)`.
- `affected`: `--changed` is a comma-separated list of paths (items trimmed,
  empty items dropped). Each affected task prints `NAME: files P, Q`,
  `NAME: via A, B` or `NAME: files P; via A`; the last line counts the
  affected tasks out of the selected ones.

Errors go to stderr. Checks run in this order and stop at the first failing
step:

1. usage (exit 1): an unknown command, unknown option, missing option value,
   wrong number of positionals, `stale` without `--manifest`/`--cache` or
   `affected` without `--changed` prints the single line `usage: task-graph
   <command> <taskfile> [targets...] [options]; commands: validate, order,
   schedule, critical-path, stale, graph, explain, fmt, affected`; then
   `error: invalid --var 'TEXT'` (not `NAME=VALUE` with a
   valid variable name), `error: --workers must be a positive integer`,
   `error: --format must be dot or json` and `error: --manifest and --cache
   must be used together` (exit 1);
2. `error: cannot read PATH` for the Taskfile (exit 1);
3. every parse error as `error: line N: MESSAGE` (exit 2);
4. every `validateGraph` message as `error: MESSAGE` (exit 2);
5. `error: dependency cycle a -> b -> a` from `findCycle` (exit 3);
6. `error: unknown task 'NAME'` / `error: no task has tag 'TAG'` for targets
   or the explained task, then `error: unknown task 'NAME'` for the first
   unknown `--fail` name (exit 1);
7. `error: cannot read PATH` for the manifest, then the cache, then
   `error: MESSAGE` for an invalid manifest or cache (exit 1).

Sample Taskfiles with manifests and caches live in `examples/`:

- `web.taskfile`: install, codegen, compile, lint, test, bundle and package;
  its cache predates a schema change, so `codegen` is `inputs-changed` and the
  staleness propagates to everything downstream while `install` and `lint`
  stay up to date.
- `release.taskfile`: tags (`@docs`, `@check`, `@release`), priorities, brace
  globs and a literal `$$`; `docs` has changed inputs and `publish` has never
  run (`missing-cache`).
- `monorepo.taskfile`: a wide package graph that contends for workers; a
  stylesheet change makes `ui` stale.

```text
npm run task-graph -- stale tools/task-graph/examples/web.taskfile --manifest tools/task-graph/examples/web.manifest --cache tools/task-graph/examples/web.cache.json
npm run task-graph -- schedule tools/task-graph/examples/monorepo.taskfile --workers 2
```
