---
name: advisor
description: >
  Advisor mode: run the task on the current, cheaper executor model and consult a
  stronger advisor model only at decision points (plan, review, stuck and
  consequential decisions). Use for "/advisor", "advisor mode", "use an advisor",
  or when the user wants lower cost with a stronger model on big decisions. The
  executor does all reading, edits and checks; the advisor only advises through a
  budgeted read-only consult. Not a permission boundary or delivery workflow.
---

# Advisor

Advisor mode inverts delegation. Instead of an expensive session farming work out
to cheaper workers, a **cheaper executor** (the current session) does all the work
and asks a **stronger advisor** for judgment at a few decision points. Executor
tokens are cheap; advice is short and rare. This follows Anthropic's advisor
strategy: the executor decides when to consult, typically two or three times per
coding task, and the advisor never acts.

An explicit advisor request authorizes read-only native advisor consults with the
resolved model. It runs inside the owner skill: [implement](../implement/SKILL.md)
for code changes, or the skill that owns the task (for example review, investigate
or research-brief). It does not change the ask, grant permissions or publish.
Plan-only requests describe the checkpoints without consulting.

## 1. Preflight (one line)

Resolve the advisor from the host's live models (the model IDs the native task tool
offers, or a host-verified catalog file):

```text
node <skill>\scripts\advisor.mjs resolve --catalog <models.json> [--checkout <dir>]
```

State the executor (the session model when the host reports it, else "current
session"), the advisor model/effort and the consult budget. If the session already
runs the advisor model or one at least as expensive, advisor mode adds cost without
savings: suggest switching the session to a cheaper model (for example with
`/model`) or continue without consults. Report actual model settings only when the
host reports them.

## 2. Execute everything yourself

Follow the owner skill in full: scoping, edits, focused and functional checks, the
final gate and delivery. Never hand work to the advisor. A cheaper executor pays
for itself only in few turns: batch independent reads and edits as parallel tool
calls, write each file whole where you can, and run focused checks once after a
batch of edits, rerunning only what failed. Consult only here:

| Checkpoint | When | Skip when |
|---|---|---|
| `plan` | Before substantive edits, when the design is open: no executable contract (tests that pin the public API, outputs or messages) covers the main behavior, or the change touches a risk surface (security or permissions, data integrity or migration, concurrency, public contracts beyond the tests). | Trivial fixes, or the provided acceptance tests pin the design you will build. |
| `review` | After focused and functional checks, before the final gate, when a requirement has no passing check, the diff touches a risk surface, or you are not confident in it. | Every requirement maps to a passing named check and the change stays inside tested contracts, whatever its size. |
| `stuck` | After two failed attempts at the same failure, or an unexplained contradiction. | Never skip when truly stuck. |
| `decision` | Before a consequential, hard-to-reverse choice (data, public contracts, security). | Reversible choices that follow project patterns. |

Advice is worth its cost only where it can change the outcome, so consult on
evidence, not by habit. The default budget is **3 consults per task**, enforced by
the ledger. A change fully pinned by passing contract tests may need none; an open
or risky change typically uses `plan` and `review`.

## 3. Consult protocol

1. Write a packet in the session artifact directory, outside the checkout. The
   advisor does **not** see your transcript, so make it self-contained:

   ```json
   {
     "id": "<slug>", "checkpoint": "plan|review|stuck|decision",
     "checkout": "<absolute checkout>",
     "question": "<the precise judgment you need>",
     "context": "<requirements, constraints and code facts you learned>",
     "options": ["<option and your preference>"],
     "evidence": ["<command and result, or a failure excerpt of at most 40 lines>"],
     "paths": ["<request file, acceptance test or key source file it may read>"]
   }
   ```

   For `review`, include the diff stat and your requirement-to-evidence checklist,
   and list the acceptance tests so the advisor can check them. See
   [packet guide](references/packets.md).
2. Generate the consult:

   ```text
   node <skill>\scripts\advisor.mjs consult <packet.json> --catalog <models.json> --ledger <session-dir>\advisor-ledger.json
   ```

3. Pass the returned `request` model/effort and `prompt` verbatim to **one
   synchronous** native task named by the packet id (fill any name or
   description the host's task tool requires), using a read-only agent type (for
   example `explore`) when the host offers one. The consult reads in one batch
   and answers. Its return is final: never poll or read its transcript.
4. Act on it. Record one line, `Advisor (<checkpoint>): <advice> -> <action>`.
   Adopt advice that fits the request; when you decline it, say why. The user's
   request, project rules and acceptance tests win over advice.
5. When the budget is exhausted, continue without consulting and say so.

Run the bundled script with `--help` only after a command fails; never read its
source.

## 4. Report

End with one line: consults used of the budget and what each changed, for example
`Advisor 2/3: plan (switched to the existing parser), review (fixed a missing validator rule)`
or `Advisor 0/3: every requirement pinned by passing contract tests`.

## Models and configuration

The advisor defaults to the `sol` family selector at `high` effort: the latest
numeric `gpt-*-sol` model in the live catalog. That is version selection, not a
capability ranking. An optional `.workloom/advisor.json` in the checkout (or
`--config`) accepts `enabled`, `model` (a family selector or exact ID), `effort`
and `maxConsults` (1-10). Requests are not forced switches.

## Boundaries

The advisor never edits, tests, commits, publishes, approves or starts agents; the
executor keeps every gate, review, commit and delivery step. Consults are not
workers and never split work. The ledger is a budget, **not a permission or
security sandbox**; host and repository policies stay in force.
