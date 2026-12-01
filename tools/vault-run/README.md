# vault-run

A deterministic grid heist game: a rules engine, solver, static analyzer, seeded
map generator, replay verification and a local CLI. Every rule below is part of
the contract; nothing is random except the seeded generator. Maps choose a rule
set: rules 1 (the default) is the original game, and rules 2 adds guard sight,
an alarm and shadows on top of it without changing anything for rules 1 maps.

```text
npm run vault-run -- <command> [options]
```

## Modules

| Module | Exports |
|---|---|
| `map.mjs` | `parseMap`, `formatMap`, `MapError` |
| `engine.mjs` | `createGame`, `step`, `run`, `play`, `render`, `trace`, `MoveError` |
| `solver.mjs` | `solve` |
| `analyze.mjs` | `analyze` |
| `generate.mjs` | `generate` |
| `replay.mjs` | `digest`, `record`, `verify`, `migrate` |

## Maps

Maps are UTF-8 text (LF or CRLF, optional BOM). Blank lines and lines starting
with `;` are ignored. Lines starting with `!` are directives, which apply
wherever they appear (the last one of a kind wins):

| Directive | Meaning |
|---|---|
| `!limit N` | Turn limit, a positive integer (default 200) |
| `!rules N` | Rule set, `1` or `2` (default 1) |
| `!alarm N` | Rules 2 only: sightings that trip the alarm, a positive integer (default 3) |

Every other line is a grid row; rows must have equal width.

| Tile | Meaning |
|---|---|
| `#` | Wall |
| `.` | Floor |
| `@` | Player start (exactly one) |
| `E` | Exit (at least one) |
| `K` | Key |
| `D` | Locked door |
| `$` | Coin |
| `>` `<` `^` `v` | Guard on floor, initially facing east, west, north or south |
| `1`-`9` | Teleporter; each digit used must appear exactly twice |
| `~` | Rules 2 only: shadow, a floor tile that hides the player standing on it |

Invalid directives report `rules must be 1 or 2`, `alarm must be a positive
integer` or, for a valid `!alarm` in a rules 1 map, `alarm requires rules 2`;
`~` in a rules 1 map is an unknown tile. `parseMap` also returns `rules` and
`alarmLimit` (`null` for rules 1).

`formatMap` writes the canonical form: `!limit N` (plus `!rules 2` and
`!alarm N` for rules 2 maps), then the rows with `@` and guard glyphs restored,
LF line endings and a final newline.

## Turn rules

Moves are `N`, `E`, `S`, `W` and `.` (wait), case-insensitive. Each move is one
turn, even when blocked:

1. The player steps into the target cell unless it is outside the grid, a wall,
   or a locked door while holding no key. Entering a door spends one key and
   opens it to floor. Entering a key or coin collects it (coins score 10).
   Entering a teleporter moves the player to its partner, unless a guard stands
   there; waiting on a teleporter does nothing.
2. Walking into a guard loses immediately (`caught`).
3. Reaching an exit wins before guards move; the bonus is `limit - turns`.
4. Guards then move one cell in reading order of their current positions. A
   guard blocked by the edge, a wall, a locked door or another guard reverses
   and stays put. Guards walk over keys, coins, teleporters and exits without
   using them. Guards are numbered from 1 in the map's reading order.
5. A guard ending on the player loses (`caught`); reaching the limit loses
   (`limit`). Moves after the game ends are ignored.

### Rules 2: sight, alarm and shadows

Rules 2 keeps every rule above. After the capture check in step 5 and before
the limit check, each guard that sees the player, in guard-number order, raises
the alarm by one (`guard G spotted player`). A guard sees every cell straight
ahead in its current facing (after its move or reversal) until the edge, a wall
or a locked door; other guards, items, teleporters and shadows do not block
sight, and an opened door no longer does. A player standing on a shadow `~` is
never seen. When the alarm reaches the map's `!alarm` value the game is lost
(`alarm tripped`, reason `spotted`), even on the final turn. Sightings never
happen on a turn that is won or caught. The win bonus becomes
`max(0, limit - turns - 10 * alarm)`.

Rules 2 summaries add `alarm` after `position`, and `render` adds
`alarm=A/N` before any `reason=`.

`trace` reports one line per turn, `turn T: event; event`, using the events
`player moved to r,c`, `player blocked`, `player waited`, `door opened at r,c`,
`key collected at r,c`, `coin collected at r,c`, `teleported to r,c`,
`teleport blocked at r,c`, `guard G moved to r,c`, `guard G reversed to DIR`,
`guard G spotted player`, `caught at r,c`, `won`, `alarm tripped` and
`limit reached`.

## Solving, analysis, generation and replays

- `solve(map, { allCoins, ghost })` returns the shortest winning move string,
  breaking ties in `N`, `E`, `S`, `W`, `.` order; with `allCoins` a win counts
  only after every coin is collected, and with `ghost` only if the player is
  never spotted. The alarm level is part of the search state. It returns `null`
  when no such win exists.
- `analyze(map)` ignores guards, keys and the limit (doors are passable) and
  reports `reachable`, `unreachableCoins`, `unreachableKeys`,
  `unreachableExits`, `keyDeficit`, `idleGuards` and `shortestExit`. Rules 2
  reports add `watched` (reachable non-shadow cells, in reading order, that some
  guard sees from its starting cell and facing) and `shadows` (reachable `~`).
- `generate({ seed, width, height, guards, coins, keys, rules, shadows })`
  returns a canonical, deterministic map whose every coin can be collected
  before winning. `rules` is 1 or 2 (default 1) and `shadows` 0-9 (default 0,
  and only with rules 2). Rules 1 output is unchanged; rules 2 maps get
  `!rules 2`, `!alarm 3`, the exact shadow count and a ghost win with every
  coin.
- `record(map, moves)` and `verify(map, replay)` bind moves and results to the
  canonical map digest and report each mismatch. Rules 1 maps still record
  `version 1` replays; rules 2 maps record version 2 replays
  (`{ version: 2, rules, map, moves, result }` with `result.alarm`).
  `migrate(replay)` upgrades a version 1 replay to version 2 with `rules: 1`,
  normalizes a version 2 replay, and returns `null` for anything else. `verify`
  migrates first, then reports `map digest mismatch`, `rules mismatch: replay
  uses rules R but map uses rules M` and every result field the map's rules
  define.

## Commands

| Command | Output | Exit codes |
|---|---|---|
| `validate <map>` | `ok WxH guards=G coins=C keys=K doors=D teleporters=T`, then `rules=2 alarm=N shadows=S` for rules 2 | 0, 2 |
| `play <map> [--moves S]` | JSON summary | 0, 1, 2 |
| `render <map> [--moves S]` | board and `status=...` line (`X` marks a capture) | 0, 1, 2 |
| `trace <map> --moves S` | one line per turn | 0, 1, 2 |
| `solve <map> [--all-coins] [--ghost]` | moves or `unsolvable` | 0, 2, 3 |
| `analyze <map>` | JSON report | 0, 2 |
| `generate --seed N --size WxH [--guards G] [--coins C] [--keys K] [--rules R] [--shadows S]` | map text | 0, 1 |
| `record <map> --moves S` | JSON replay | 0, 1, 2 |
| `verify <map> <replay>` | `verified` | 0, 1, 2, 4 |
| `migrate <replay>` | version 2 replay JSON | 0, 1, 4 |

Exit code 1 covers usage, unreadable files, invalid moves and invalid generate
options; 2 is an invalid map; 3 is an unsolvable map; 4 is a failed replay or,
for `migrate`, `error: unsupported replay version`. Sample maps live in
`maps/`; `stealth.txt` is a rules 2 map.
