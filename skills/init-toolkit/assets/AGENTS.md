<!-- workloom:start -->
# Workloom workspace

Use the `workloom` plugin from `sebastienlevert/skills` as this workspace's
workflow entry point. Load the relevant skill and follow its current instructions
instead of duplicating its procedures in this file.

## Route work by intent

| Intent | Skill |
|---|---|
| Clone, check out, reuse, or explicitly migrate a repository | `setup-repo` |
| Investigate a failure or establish a root cause | `investigate` |
| Draft or create an issue or epic | `new-issue`, `new-epic` |
| Write a specification or architecture decision | `new-spec`, `new-adr` |
| Implement a scoped change through a draft PR | `implement` |
| Explicitly test one product assumption with an interactive experiment | `prototype` |
| Explicitly orchestrate the delivery lifecycle | `factory`, with the requested mode |
| Ship a finished change, watch pending work, then hand off | `ship` |
| Publish, watch, approve, or risk-gate merge one PR independently | `pr`, `watch`, `approve`, `merge` |
| Plan focused verification | `test-plan` |
| Demonstrate a completed ask with experience evidence on its PR | `prove` |
| Explicitly compare a skill/workflow with a baseline | `skill-eval` |
| Review changes or assess review feedback | `review`, `triage` |
| Fix authorized PR feedback or conflicts | `address-pr-feedback` |
| Keep a PR branch current with its target and reconcile integration comments | `resolve` |
| Publish reviewed findings at specific diff lines | `post-pr-comments` |
| Assess PR readiness without publishing | `pr`, assessment mode |
| Research a question or write an outcome-driven HTML paper | `research-brief`, `paper` |

For substantial independent implementation, research, review, or proof work,
the relevant owner skill may route execution through `swarm` automatically.
Keep simple or coupled work direct; `swarm` is an execution strategy, not a new
delivery stage or permission grant.

Use only the stages the task needs; a question or small lookup isn't a full
delivery pipeline. If a required skill isn't available, report the missing
dependency instead of inventing its behavior.

## Keep responsibilities clear

- `setup-repo` owns checkout layout, approved identities, and local registry
  maintenance. Read the local registry before repository work when one exists;
  preserve unrelated work and keep edits in the task's actual checkout.
- Project-specific instructions and the host's instruction precedence still
  apply. This routing file doesn't replace contributor rules or tool permissions.
- Use `gh` for GitHub operations. Review or preparation alone doesn't authorize
  posting, pushing fixes, approving, resolving threads, or merging.
- Installation and initialization don't authorize any downstream workflow.
  Run `init-toolkit` only when explicitly invoked by the user, never implicitly
  because this file is present or another skill needs a workspace.
- `ship` starts only on explicit request. Its Copilot `/every` jobs stay scoped
  to one PR; approval follows trusted root `APPROVALS.md` and GitHub eligibility,
  never self-approves or merges by default. Explicit `--merge` routes risk-aware
  closure through `merge`; its trusted policy and all native merge rules must
  pass. Default runs cancel their jobs and ask for the next action when clean or
  human-blocked; `--keep-watching` explicitly retains idle monitoring. A handoff
  choice cannot waive repository gates. Other skills don't silently start its watcher.

Keep local overrides and machine-specific repository registry data outside this
managed block. Refresh the block through `init-toolkit`, not by copying skill
procedures here. This file doesn't install skills, change host settings or trust,
or guarantee that every host loads it across child repository boundaries.
<!-- workloom:end -->
