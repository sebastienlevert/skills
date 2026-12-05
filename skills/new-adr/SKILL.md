---
name: new-adr
description: >
  Author or update an architecture decision record in any project using its own
  conventions. Use for "new ADR", "record this architectural decision", or
  "document the alternatives and tradeoffs". Separate proposed from accepted
  decisions; use a fresh-base task worktree and draft PR for persisted changes.
  No product-specific tooling, mandatory ADR gate, or automatic implementation.
---

# New ADR

Record a significant, durable choice and its tradeoffs. An ADR explains **why**
a decision was made; a specification owns the behavioral requirements. Routine
renaming, helper extraction, or a small bug fix does not require an ADR.

## Establish the decision

1. Preserve the original decision request, constraints, alternatives and actual
   approval evidence. Resolve the authorized repository and related work.
2. Read project instructions, existing ADRs, relevant specs and direct consumers.
   Follow existing placement, identifiers, numbering, statuses and index rules.
   Do not impose a new ADR framework or tooling.
3. Determine whether this clarifies an existing decision, supersedes an accepted
   choice, or records a genuinely new choice. Reuse existing records where
   appropriate; preserve supersession links and historical context.
4. Distinguish established facts from proposed choices and reconstructed rationale.
   When material context or decisions are missing, invoke
   [clarify](../clarify/SKILL.md) before writing the record. Pass the original
   request and researched evidence; reuse its confirmed brief without restarting
   the interview. Skip clarification when context is already sufficient.
   An incomplete brief blocks complete artifact drafting.
   Deferred choices remain Proposed or explicitly unresolved; confirmation never
   supplies architectural approval.

## Write the smallest useful record

Use the repository's template. Otherwise:

```markdown
# Decision title
Status: Proposed
Related work: <verified links when present>

## Context
Problem, constraints, evidence and decision scope.

## Options
Viable alternatives, including keeping the current approach where meaningful.

## Decision
Chosen or proposed option, why it fits, and responsibility boundaries.

## Consequences
Benefits, costs, risks, compatibility/migration and verification implications.

## Open questions and supersession
Unknowns, actual approval evidence, and related/superseded records.
```

Do not label a proposed choice Accepted without an actual decision. Accepted does
not mean implemented or verified. Do not rewrite history to make current code
look intentional, or silently change an accepted decision through a wording fix.
Link contracts instead of duplicating requirements and acceptance lists.

## Persist and deliver when requested

A chat-only draft makes no files or GitHub changes. `/new-adr <request>` or an
explicit request to save the decision in the repository authorizes scoped document
changes and a draft PR, including one missing scoped delivery issue under
[pr's closing contract](../pr/SKILL.md#issue-closure), not source implementation.
Reuse a qualifying existing issue first; a chat-only draft creates none.

For persisted work:

- Verify repository/host and use `gh` for GitHub operations.
- Fetch latest remote state. Safely pull the clean selected base with
  `git pull --ff-only <remote> <base>`; never pull it into an unrelated branch.
- Use a dedicated sibling worktree/branch from the fresh remote base. Preserve
  dirty/shared/diverged checkouts; disclose when the base could not safely be
  pulled. Reuse the same task worktree/PR for follow-ups, without force-pushing.
  For a bare container, task worktrees are siblings of main/default inside the
  container; never nest them inside a source checkout.
- Change only the decision and directly affected navigation/references. Run the
  project's relevant document/link checks and review consistency; do not run
  unrelated application builds or add a documentation gate to ordinary tasks.
- Resolve a qualifying closing issue before committing/publishing, or obtain
  the one missing record-delivery issue through new-issue under
  [pr's closing contract](../pr/SKILL.md#issue-closure). Proposed status and broader
  work stay honest.
- Inspect/stage owned files, follow the
  [Conventional Commit contract](../pr/SKILL.md#conventional-publication) for new
  subjects/PR titles with applicable attribution, push the branch, and open a
  **draft PR** with a Conventional Commit title. Apply the
  [issue-closure contract](../pr/SKILL.md#issue-closure): use `Closes #ID` for a
  fully completed decision-record issue, not broader implementation or acceptance
  work that remains open. Partial/related issues use non-closing references.
  Use the verified issue receipt from the preceding step.
  Verify repository, title, base/head, changed files, draft state, canonical URL and
  closing clauses/linkage under that contract.

If the repository has no ADR convention, choose a minimal Markdown location,
state that choice, and avoid installing a framework. Significant unresolved
decisions remain Proposed. Do not merge, mark ready, implement the decision,
or require other work to wait for an ADR unless project policy actually says so.

## Acceptance checks

- Existing decisions are discovered before creating a competing record.
- Proposed versus accepted status matches actual evidence.
- The record explains alternatives and consequences without duplicating a spec.
- Document-only work preserves source behavior and avoids unrelated gates.
- Persisted delivery uses an isolated fresh-base worktree and one draft PR.

## Shared writing style

Use the [Workloom writing guide](../../WRITING.md) for generated prose.
Select the profile for each output, not the skill: technical for instructions
and technical records; conversational for replies, papers and research.
Reuse the guide when unchanged. Preserve facts, identifiers, source text,
requirement force, uncertainty and authority; follow project language and formats.

## Shared project vocabulary

For repo-backed work, resolve the authorized project, then invoke
[glossary](../glossary/SKILL.md) in **consult** mode. Use root `GLOSSARY.md`
canonical terms and aliases; reference the glossary in artifacts and pass its
term map/revision to other owners. Consultation is read-only. Missing or changed
terms remain proposals unless document writes are already authorized within scope;
include needed edits in the task's existing plan/worktree/PR.
