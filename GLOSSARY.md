# Workloom glossary

Use this vocabulary when developers and agents discuss Workloom's workflows.
Definitions describe documented contracts, not proof of runtime success or
permission to perform an action. Native state names and user authority stay intact.

Coverage: current workflow contracts and representative skill-discovery code at
`b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0`. This is not an inventory of every
identifier or a reconstruction of hidden business intent. The new glossary
owner is Proposed; pending feature changes are not presented as current contracts.

## Terms

### Glossary
**Definition:** The repository-root vocabulary connecting canonical concepts, their aliases, boundaries, relationships and evidence.
**Scope:** Shared project language; not a permission or architecture-approval gate.
**Relationships:** Defines terms used by [skills](#skill), [workflows](#workflow) and their [artifacts](#artifact).
**Status:** Proposed.
**Evidence:** [Glossary execution plan](https://github.com/sebastienlevert/workloom/issues/51).

### Skill
**Definition:** A reusable, discoverable instruction entry that owns a focused task.
**Scope:** Workloom's bundled skills, not a native host command with a coincidentally similar name.
**Relationships:** Invoked by a [workflow](#workflow); may act as an [owner skill](#owner-skill).
**Code mappings:** `SKILL.md` frontmatter `name`, checked against its directory by `skillName`.
**Status:** Documented.
**Evidence:** [Catalog](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/README.md), [discovery validator](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/scripts/validate-marketplace.mjs).

### Workflow
**Definition:** A scoped sequence of owning skills that delivers a requested outcome.
**Relationships:** Invokes [skills](#skill), preserves [authority](#authority), and produces [artifacts](#artifact).
**Distinctions:** Loading one skill does not authorize the entire sequence.
**Status:** Documented.
**Evidence:** [Workflow entry point](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/init-toolkit/assets/AGENTS.md).

### Owner skill
**Definition:** The skill responsible for a particular operation and its verification; callers reuse its contract rather than copying it.
**Aliases:** Owning skill.
**Scope:** Operational responsibility, not a human assignee or permission holder.
**Relationships:** Is a [skill](#skill) invoked by a [workflow](#workflow).
**Status:** Documented.
**Evidence:** [Factory owner chain](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/factory/SKILL.md).

### Artifact
**Definition:** A usable output such as a document, issue, PR-hosted proof or other requested deliverable.
**Relationships:** Produced by a [workflow](#workflow) within its [scope](#scope); may include [verification evidence](#verification-evidence).
**Distinctions:** A reference or completion claim alone does not verify its contents.
**Status:** Documented.
**Evidence:** [Paper delivery](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/paper/SKILL.md), [proof delivery](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/prove/SKILL.md).

### Scope
**Definition:** The bounded outcome, affected surfaces, constraints and non-goals of a task.
**Relationships:** Bounds an [issue](#issue) or [workflow](#workflow); is preserved separately from [authority](#authority).
**Distinctions:** Scope, severity and disposition are different judgments.
**Status:** Documented.
**Evidence:** [Issue scope](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/new-issue/SKILL.md), [triage boundaries](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/triage/SKILL.md).

### Authority
**Definition:** The actual user-requested and policy-permitted effects an owner may perform for the exact task.
**Relationships:** Constrains a [workflow](#workflow) within its [scope](#scope).
**Distinctions:** Skill loading, issue content, glossary definitions and successful checks do not grant permission; [approval](#approval) alone does not authorize merge.
**Status:** Documented.
**Evidence:** [Factory authority](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/factory/SKILL.md), [Ship authority](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/ship/SKILL.md).

### Acceptance criterion
**Definition:** An observable result that establishes whether the requested outcome has been achieved.
**Relationships:** Belongs to an [issue](#issue) or [specification](#specification); is checked by [verification evidence](#verification-evidence).
**Distinctions:** A proposed check is not a performed check or a passing result.
**Status:** Documented.
**Evidence:** [Issue acceptance](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/new-issue/SKILL.md), [verification planning](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/test-plan/SKILL.md).

### Issue
**Definition:** A project-native GitHub work item describing one coherent outcome, its evidence, scope and observable acceptance.
**Relationships:** Expresses [scope](#scope) and [acceptance criteria](#acceptance-criterion); may serve as a [source issue](#source-issue) or [execution-plan issue](#execution-plan-issue).
**Distinctions:** Creating an issue does not authorize implementation.
**Status:** Documented.
**Evidence:** [New issue](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/new-issue/SKILL.md).

### Source issue
**Definition:** The existing issue whose original outcome and acceptance an implementation execution must preserve.
**Relationships:** Is an [issue](#issue), tracked by a distinct [execution-plan issue](#execution-plan-issue).
**Distinctions:** An existing source issue does not replace the published full-plan gate.
**Status:** Documented.
**Evidence:** [Plan-issue source ownership](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/plan-issue/SKILL.md).

### Execution-plan issue
**Definition:** The new, verified issue containing the complete current plan for one authorized implementation execution.
**Scope:** Created before edits; recovered rather than duplicated on interruption.
**Relationships:** Is an [issue](#issue), preserves a [source issue](#source-issue) when supplied, and records the [task worktree](#task-worktree) and verification plan.
**Distinctions:** A chat plan or local checklist is not this published record.
**Status:** Documented.
**Evidence:** [Plan-issue](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/plan-issue/SKILL.md), [implementation gate](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/implement/SKILL.md).

### Epic
**Definition:** A parent planning surface for a product outcome and its boundaries; coherent child issues are independently verifiable slices.
**Relationships:** Groups [issues](#issue) within a release [scope](#scope).
**Distinctions:** Parent creation does not authorize invented children; child counts alone are not epic completion.
**Status:** Documented.
**Evidence:** [New epic](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/new-epic/SKILL.md).

### Specification
**Definition:** The project-native behavioral contract describing requirements, boundaries and observable acceptance.
**Relationships:** Is an [artifact](#artifact) defining [scope](#scope) and [acceptance criteria](#acceptance-criterion).
**Distinctions:** An [ADR](#adr) owns decision rationale rather than duplicating behavioral requirements.
**Status:** Documented.
**Evidence:** [New spec](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/new-spec/SKILL.md), [ADR responsibility](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/new-adr/SKILL.md).

### ADR
**Definition:** An architecture decision record explaining a significant durable choice, alternatives, rationale and consequences.
**Aliases:** Architecture decision record.
**Relationships:** Is an [artifact](#artifact) explaining choices related to a [specification](#specification).
**Distinctions:** Proposed is not Accepted; Accepted is not implemented or verified.
**Status:** Documented.
**Evidence:** [New ADR](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/new-adr/SKILL.md).

### Task worktree
**Definition:** An isolated checkout and branch for the exact task, placed beside the base checkout under the repository's layout.
**Aliases:** Task checkout.
**Relationships:** Hosts implementation tracked by an [execution-plan issue](#execution-plan-issue) and produces a [candidate](#candidate).
**Distinctions:** It is not the repository container or an unrelated shared checkout.
**Status:** Documented.
**Evidence:** [Repository layout](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/setup-repo/SKILL.md), [implementation isolation](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/implement/SKILL.md).

### Candidate
**Definition:** The exact feature revision and target context evaluated for review, validation, proof or merge.
**Relationships:** Binds [head](#head) and [base](#base); is assessed through [review](#review) and [verification evidence](#verification-evidence).
**Distinctions:** Evidence for an older candidate is not automatically current.
**Status:** Documented.
**Evidence:** [PR readiness](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/pr/SKILL.md), [proof inputs](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/prove/SKILL.md).

### Head
**Definition:** The feature repository, branch and exact commit revision under evaluation.
**Scope:** PR/candidate identity, not an unbound latest revision.
**Relationships:** Is part of a [candidate](#candidate) compared with its [base](#base).
**Status:** Documented.
**Evidence:** [PR target identity](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/pr/SKILL.md).

### Base
**Definition:** The actual target branch and observed revision into which the feature is intended to integrate.
**Relationships:** Is part of a [candidate](#candidate); target movement may invalidate evidence for its [head](#head).
**Distinctions:** The base is not always main; integrating base into head is not merging the PR.
**Status:** Documented.
**Evidence:** [Resolve target movement](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/resolve/SKILL.md), [base selection](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/implement/SKILL.md).

### Draft PR
**Definition:** A pushed pull request explicitly delivered in draft state for review, without implying readying or merge.
**Aliases:** Draft pull request.
**Relationships:** Publishes a [candidate](#candidate) from a [task worktree](#task-worktree), with links to completed [issues](#issue).
**Distinctions:** Draft creation does not close linked issues or establish delivery proof by itself.
**Status:** Documented.
**Evidence:** [Implementation delivery](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/implement/SKILL.md), [PR issue closure](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/pr/SKILL.md).

### Review
**Definition:** A revision-bound assessment of consequential findings and evidence limits, advisory unless publication is authorized.
**Relationships:** Assesses a [candidate](#candidate); is distinct from native [approval](#approval).
**Distinctions:** A clean COMMENT review is not an APPROVE review, a fix or merge authority.
**Status:** Documented.
**Evidence:** [Review modes](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/review/SKILL.md).

### Approval
**Definition:** An eligible native GitHub APPROVE review bound to an exact commit under the actual applicable policy.
**Scope:** Native PR review contribution, not a tool-permission answer or general user consent.
**Relationships:** Applies to a [candidate](#candidate) after [review](#review); still respects [authority](#authority).
**Distinctions:** Self-approval is not permitted; approval alone never supplies merge authority.
**Status:** Documented.
**Evidence:** [Approve](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/approve/SKILL.md), [Ship consent](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/ship/SKILL.md).

### Verification evidence
**Definition:** Observed checks or scenarios tied to the actual tested revision and relevant inputs, with results and limitations.
**Relationships:** Checks [acceptance criteria](#acceptance-criterion) for a [candidate](#candidate); contributes to [proof](#proof).
**Distinctions:** Proposed tests, mocks, startup-only probes and stale passes are not equivalent to current functional evidence.
**Status:** Documented.
**Evidence:** [Implementation validation](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/implement/SKILL.md), [proof verification](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/prove/SKILL.md).

### Proof
**Definition:** Current observed acceptance evidence, with applicable media/evaluation and verified revision-bound PR-comment publication for delivery.
**Relationships:** Uses [verification evidence](#verification-evidence) and [artifacts](#artifact) for the exact [candidate](#candidate).
**Distinctions:** Prototype evidence stays labeled and cannot satisfy a production delivery-proof gate.
**Status:** Documented.
**Evidence:** [Prove](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/prove/SKILL.md), [prototype limits](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/prototype/SKILL.md).

### Factory batch
**Definition:** A finite ordered list of canonical issues delivered sequentially to the user-selected endpoint, with one current item and retained limits/recovery state.
**Relationships:** Is a [workflow](#workflow) processing [source issues](#source-issue), creating [draft PRs](#draft-pr) and optionally using a [Ship run](#ship-run).
**Distinctions:** A pending child or queued merge cannot advance the cursor.
**Status:** Documented.
**Evidence:** [Factory](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/factory/SKILL.md).

### Ship run
**Definition:** One exact-PR lifecycle with bound authority, current evidence, owner sequencing and one native checkpoint while useful pending work remains.
**Relationships:** Is a [workflow](#workflow) operating on a [candidate](#candidate) and [proof](#proof), ending at a [terminal handoff](#terminal-handoff) or verified merge.
**Distinctions:** Ship does not imply merge; explicit merge consent remains conditional on real gates.
**Status:** Documented.
**Evidence:** [Ship](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/ship/SKILL.md), [watch record](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/ship/references/watch-contract.md).

### Queue admission
**Definition:** Acceptance of the exact candidate into the required native merge queue.
**Scope:** GitHub merge-queue admission in these workflow contracts.
**Relationships:** May leave a [Ship run](#ship-run) or [Factory batch](#factory-batch) waiting for the actual merge outcome.
**Distinctions:** Queued is not merged; cancellation of a session/job does not retract queue intent.
**Status:** Documented.
**Evidence:** [Merge outcomes](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/merge/SKILL.md), [queue lifecycle](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/ship/SKILL.md).

### Terminal handoff
**Definition:** A verified inactive owner result at its authorized endpoint, with current evidence and owned-job/queue cleanup accounted for.
**Scope:** Factory caller endpoint handoff; not any stopped or blocked turn.
**Relationships:** Returned by a [Ship run](#ship-run) to its [Factory batch](#factory-batch) when called by Factory.
**Distinctions:** A finished response, idle indicator, completion claim or [queue admission](#queue-admission) alone does not establish the endpoint.
**Status:** Documented.
**Evidence:** [Factory caller handoff](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/ship/SKILL.md), [endpoint gates](https://github.com/sebastienlevert/workloom/blob/b892dac2f2a5cb54a4305b2b14bc1eb7e04719c0/skills/factory/SKILL.md).
