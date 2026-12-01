# Advisor packet guide

A consult is only as good as its packet. The advisor cannot see the executor's
transcript, so a packet must carry the judgment needed, the facts behind it and
where to look. Keep it short: a focused packet costs less and gets sharper advice.
The advisor reads the decisive files in one batch, with one targeted follow-up
allowed for a concrete review uncertainty, so list the few paths
that matter most (the request, the key source files and the decisive tests)
rather than every file you touched.

## Plan

Ask before substantive edits, once you know the requirements and relevant code.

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

Ask after focused and functional checks pass, before the final gate. Include the
diff stat, untracked files and the requirement-to-evidence checklist. Name your
own new/changed tests beside the acceptance tests. Passing those tests is not a
reason to skip review: ask for concrete defects in error paths, compatibility,
design, test strength and scope, with a reproducing input or missing assertion.

```json
{
  "id": "import-review", "checkpoint": "review",
  "checkout": "C:\\work\\orders",
  "question": "Does the change meet every requirement, including ones enforced by other components?",
  "context": "Checklist: per-row errors (import.test.ts), rollback on any error (import.test.ts), CLI flag documented (README), audit log entry (audit.test.ts).",
  "evidence": ["git diff --stat: 6 files changed, 312 insertions", "npm test -- import audit -> 18 passed"],
  "paths": ["docs/issues/412.md", "src/orders/import.ts", "tests/orders/import.test.ts"]
}
```

## Stuck

Ask after two failed attempts. Give the failing output and what you already tried.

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
