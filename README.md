<p align="center">
  <img src="assets/workloom-logo.svg" alt="Workloom" width="320">
</p>

Workloom weaves focused skills into workflows for building, reviewing, researching,
and writing with **GitHub Copilot CLI**, **Claude Code**, and **Codex**.

## Skills

| Skill | What it does |
|---|---|
| [init](skills/init/SKILL.md) | Initialize a workspace, or append engineering-only repository guidance with `--repo`. |
| [setup-repo](skills/setup-repo/SKILL.md) | Set up a repository and sibling worktrees. |
| [new-issue](skills/new-issue/SKILL.md) | Research, draft, or create an issue. |
| [plan-issue](skills/plan-issue/SKILL.md) | Create and maintain a new issue containing the full implementation plan. |
| [new-epic](skills/new-epic/SKILL.md) | Break an outcome into a scoped epic. |
| [new-spec](skills/new-spec/SKILL.md) | Write a project-native specification. |
| [new-adr](skills/new-adr/SKILL.md) | Record an architectural decision and its tradeoffs. |
| [investigate](skills/investigate/SKILL.md) | Trace a failure and establish its root cause. |
| [test-plan](skills/test-plan/SKILL.md) | Plan focused, risk-based verification. |
| [implement](skills/implement/SKILL.md) | Create a full-plan issue first, then deliver validated code and a draft PR. |
| [prototype](skills/prototype/SKILL.md) | Test one product assumption with a clearly labeled interactive slice. |
| [factory](skills/factory/SKILL.md) | Deliver an ordered issue list sequentially; `--ship` uses Ship and `--merge` implies Ship through merge. |
| [pr](skills/pr/SKILL.md) | Assess readiness, publish, or explicitly mark a PR ready. |
| [review](skills/review/SKILL.md) | Review code, contracts, and follow-up fixes. |
| [prove](skills/prove/SKILL.md) | Demonstrate acceptance with real experience evidence and PR-hosted proof. |
| [skill-eval](skills/skill-eval/SKILL.md) | Compare an explicitly selected workflow with a baseline using outcomes and effort. |
| [triage](skills/triage/SKILL.md) | Prioritize work and assess review feedback. |
| [post](skills/post/SKILL.md) | Publish reviewed findings at their PR diff lines. |
| [address](skills/address/SKILL.md) | Fix feedback and conflicts, then reply with evidence. |
| [resolve](skills/resolve/SKILL.md) | Merge target advances into the PR branch, reconcile conflicts, and reply with evidence. |
| [watch](skills/watch/SKILL.md) | Keep a PR's feedback, conflicts, and CI moving. |
| [approve](skills/approve/SKILL.md) | Approve eligible PRs under repository policy. |
| [merge](skills/merge/SKILL.md) | Merge when risk, confidence, and repository rules permit. |
| [ship](skills/ship/SKILL.md) | Coordinate publication, review, fixes, proof, and approval. |
| [paper](skills/paper/SKILL.md) | Create interactive HTML papers with an integrated light review. |
| [research-brief](skills/research-brief/SKILL.md) | Produce source-grounded research for a decision. |

`/implement` always invokes `/plan-issue` before code changes. The new tracking
issue contains the complete current plan even when a source issue/PR already
exists. `/plan-issue` reuses `/new-issue` for creation; other workflows reuse this
owner rather than duplicating planning. Interrupted executions recover their
verified issue, and material plan changes update its full body before edits.

`/factory owner/repo#123 owner/repo#124 --merge` delivers those issues **one after
another**, refreshing the base between items. `--merge` implies `--ship --merge`;
legacy `--mode merge` is equivalent. Use `--ship` alone for Ship's review/proof
lifecycle without merge, or no flags for the existing draft workflow.
Default selection remains one issue; an explicit list is finite and ordered.
The default budget is five correction cycles per issue, including review-driven
fixes; stop earlier when complete and preserve consumed counts across Ship/resume.
Each item reaches its selected endpoint before the next starts. A blocker,
pending Ship child or queued merge pauses the batch, preserving its cursor and
receipts for resume; queue admission is not a completed merge.

`/ship --merge` is scoped conditional consent to ready and merge when current
review, required tests and verified delivery proof pass: no second `--ready`,
merge confirmation or caller sign-off prompt. It also supplies that caller's
maintainer sign-off where the trusted base policy permits it. Native required
reviews, CODEOWNERS and hard policy gates remain; session consent is not a
GitHub approving review. Plain `/ship` still hands off rather than merging.

Ship watches each PR with **one sequential checkpoint**, not separate review,
watch, approval and merge timers. It reads a shared status snapshot, runs only
due owners in order, reuses unchanged evidence, and stops on completion or a
stable blocker unless continued watching was explicitly requested. Legacy owned
timers must be verified retired before their replacement is activated.

`/address`, `/resolve` and `/review` support `--watch`: run once immediately,
then repeat after **1h, 2h, 4h, 12h, then every 24h** while enabled. Newly detected
GitHub activity requiring action within that skill's scope resets the next wait
to **1h**; unchanged or irrelevant activity keeps backing off. Activity is
detected at scheduled checks, not through a real-time subscription.
Use `/<skill> status <PR>` or
`/<skill> stop <PR>` to inspect or stop that session's operation-specific watch.
Each watch retains the skill's original scope and permissions. `/review --post`
reviews first, then invokes `/post` to publish the result; combine it with
`--watch` for recurring review and publication. Without explicit posting authority,
review stays advisory. `/post` itself is one-shot and has no watch.
Other skills' scheduling is unchanged. Daily execution requires the host session
to remain available.

## Install

| Host | Register the marketplace | Install Workloom |
|---|---|---|
| GitHub Copilot CLI | `copilot plugin marketplace add sebastienlevert/skills` | `copilot plugin install workloom@skills` |
| Claude Code | `claude plugin marketplace add sebastienlevert/skills` | `claude plugin install workloom@skills` |
| Codex | `codex plugin marketplace add sebastienlevert/skills` | `codex plugin add workloom@skills` |

Restart your session after installing.

## Repository opt-in

Explicitly say **"this repo will be using Workloom"**, or invoke
`/workloom:init --repo <repository-directory>`. This resolves a verified
Git checkout root and appends opinionated software-engineering guidance to its
`AGENTS.md`: issue-first planning, scoped implementation/validation, worktrees,
draft-PR delivery, closing links, review and explicit Ship/Factory merge gates.
Ordinary coding, review or cloning never implies initialization.
Use the qualified plugin command; Copilot's built-in `/init` is a different
initializer.

Repository mode preserves every existing byte, BOM and line ending. It adds one
separate block and leaves an existing repository block untouched on repeat runs,
including owner edits or older guidance. Malformed markers fail instead of
overwriting. Use `--dry-run` to preview; refresh requires a separately authorized
edit. No plugin installation, child-repository changes or workflow starts occur.
Without `--repo`, existing workspace initialization/managed-block refresh remains
unchanged.

## HTML papers

`workloom:paper` bundles enriched and optional Product story layouts, seven
outcome-driven starters and an author atlas with 85 component patterns.
All twelve themes keep a wide, left-aligned reading frame, native linked
subsections and light/dark switching. Finished papers have no persona/theme
dropdowns, collapsibles or footer. The shared runtime handles saved copies,
embedded-preview anchors and responsive diagrams without external assets.
