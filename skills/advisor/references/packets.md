# Advisor packet guide

A consult is only as good as its packet. The advisor cannot see the executor's
transcript, so a packet must carry the judgment needed, the facts behind it and
where to look. Keep it short: a focused packet costs less and gets sharper advice.
The advisor reads the decisive files in one batch, with one targeted follow-up
allowed for a concrete review uncertainty, so list the few paths
that matter most (the request, the key source files and the decisive tests)
rather than every file you touched.

## Plan

Ask only when a consequential design uncertainty remains after you know the
requirements and relevant code. An ordinary implementation needs no plan consult.

```json
{
  "id": "import-plan", "checkpoint": "plan",
  "checkout": "C:\\work\\orders",
  "question": "Is streaming the CSV import through the existing validator the right approach?",
  "context": "Issue #412 asks for a CSV order import with per-row errors and an all-or-nothing commit. OrderValidator already validates single orders; the repository wraps writes in a transaction helper.",
  "options": ["Stream rows through OrderValidator, then commit in one transaction (preferred)", "Load the whole file, validate in bulk, then insert"],
  "evidence": ["Existing tests: tests/orders/validator.test.ts covers single-order rules"],
  "paths": ["docs/issues/412.md", "src/orders/validator.ts", "src/db/transaction.ts"]
}
```

## Review

Ask only for a named unresolved concern after self-review and focused/functional
checks, or an explicit independent-advice request. Include its relevant diff,
untracked files and requirement-to-evidence links. Do not ask for a broad second
audit because the task is medium/large. Request a concrete defect or a decision,
with a reproducing input or missing assertion.

```json
{
  "id": "import-review", "checkpoint": "review",
  "checkout": "C:\\work\\orders",
  "question": "Can the audit-log write escape the import transaction on the rollback path?",
  "context": "The rollback test covers imported rows, but audit.ts uses a separate connection. Decide whether the same transaction must be threaded through this call.",
  "evidence": ["git diff --stat: 6 files changed, 312 insertions", "npm test -- import audit -> 18 passed"],
  "paths": ["docs/issues/412.md", "src/orders/import.ts", "tests/orders/import.test.ts"]
}
```

## Stuck

Ask after two meaningfully different attempts leave the same failure unresolved.
Give the smallest failing output and what you already tried; do not ask while a
known local fix or cheaper decisive check remains.

```json
{
  "id": "import-rollback", "checkpoint": "stuck",
  "checkout": "C:\\work\\orders",
  "question": "Why do committed rows survive a later row failure?",
  "context": "The transaction helper is used around the loop; tried awaiting each insert and moving validation before the loop.",
  "evidence": ["expected 0 orders after failure on row 3, found 2"],
  "paths": ["src/orders/import.ts", "src/db/transaction.ts"]
}
```

## Decision

Ask before a consequential or hard-to-reverse choice, with each option and its
trade-off. Do not consult for reversible choices that follow project patterns.
