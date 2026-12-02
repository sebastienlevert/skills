# Swarm configuration

Configuration controls dispatch requests and ledger limits; it does not force a
model choice, grant permissions, or override host policy. The complete shape is
illustrated in [config.example.json](config.example.json).

## Layers and precedence

Configuration merges these layers in order, with later values overriding only
the fields they specify:

1. Personal defaults: `~/.copilot/workloom/swarm.json` (on Windows,
   `%USERPROFILE%\.copilot\workloom\swarm.json`).
2. Repository defaults: `<checkout>/.workloom/swarm.json`.
3. Optional run-specific file supplied with `--config <path>`.

Role objects merge by field as well, so a run-specific effort can override the
repository's effort without replacing its model or context tier. If `--config`
is supplied, that file must exist. Each file must be valid JSON and no larger
than 64 KiB.

## Settings

| Field | Default | Accepted values and behavior |
|---|---|---|
| `version` | `1` | The only supported version is `1`. |
| `enabled` | `"auto"` | `"auto"` permits explicitly selected eligible swarm work; it does not auto-launch agents. `"off"` disables swarm. |
| `priority` | `"cost"` | Objective `"cost"` or `"time"`; neither forces delegation. Keep coupled work direct and use parallel owners only when independent work can outweigh coordination. |
| `maxConcurrency` | `4` | Integer from `1` to `64`. Reservations count before launch. |
| `maxTotalAgents` | `null` | `null` means no configured total-agent limit; otherwise integer from `1` to `256`. Every task reservation, including a delegated coordinator lead, counts. |
| `roles` | See defaults below | Keys are `coordinator`, `implementation`, `research`, `review`, and `proof`. |

Default role requests:

| Role | Model selector | Effort | Context tier |
|---|---|---|---|
| `coordinator` | `sol` | `high` | `inherit` |
| `implementation` | `luna` | `high` | `inherit` |
| `research` | `luna` | `high` | `inherit` |
| `review` | `sol` | `high` | `inherit` |
| `proof` | `luna` | `high` | `inherit` |

`model` accepts `sol`, `luna`, `inherit`, or an exact model ID in the live host
catalog. A family selector selects the numerically latest matching full-family
`gpt-*` entry from that catalog; it is not a capability ranking. `effort`
accepts `inherit`, `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, or
`max`. `contextTier` accepts `inherit`, `default`, or `long_context`.

`inherit` omits that value from the host request and leaves selection to normal
host behavior. If the catalog reports supported efforts or context tiers, an
explicit unsupported request is rejected before dispatch. When catalog
capability data is absent, support remains unknown until host admission.

The current session is the controller by default. Coordinator-role settings
configure an optional scoped native planning task, not a second mandatory lead
or a switch of the parent session's model. Missing parent settings stay unknown.
One-owner `brief` remains an explicit compatibility path and needs no ledger; it
is not an automatic cost lever or serial fallback. `route` reports `direct` when
the graph is serial, concurrency cannot overlap work, or the total-agent budget
cannot complete it in parallel, and `split` only when parallel width fits the
limits. Swarm off reports `direct`. The ready-wave
`dispatch` command still enforces active and lifetime limits before returning
any native task requests. If the worker role resolves to the same model as the
session (or `inherit`), `brief` reports `costArbitrage: false`: delegation then
adds coordination without saving cost.

## Requested versus reported execution

The ledger records what it requested separately from what the host reports.
Catalog resolution establishes a request, not the actual execution settings.
If the native receipt omits model or effort, keep that value unknown; do not
infer it from the role default, the catalog, or another task's receipt. If
reported values differ from an explicit request, keep the mismatch visible (the
task is blocked) and resolve it under normal host policy rather than silently
substituting. A report needs its host receipt source.

Neither a model selector nor `enabled: "auto"` authorizes an execution. The
host's normal admission, identity, tool, and repository policies still apply.
