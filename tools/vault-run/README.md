# vault-run

A deterministic grid heist game: a rules engine, solver, static analyzer, seeded
map generator, replay verification and a local CLI. Every rule below is part of
the contract; nothing is random except the seeded generator.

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
| `replay.mjs` | `digest`, `record`, `verify` |

## Maps

Maps are UTF-8 text (LF or CRLF, optional BOM). Blank lines and lines starting
with `;` are ignored. Lines starting with `!` are directives; the only directive
is `!limit <positive integer>` (default 200 turns). Every other line is a grid
row; rows must have equal width.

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

`formatMap` writes the canonical form: `!limit N`, then the rows with `@` and
guard glyphs restored, LF line endings and a final newline.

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

`trace` reports one line per turn, `turn T: event; event`, using the events
`player moved to r,c`, `player blocked`, `player waited`, `door opened at r,c`,
`key collected at r,c`, `coin collected at r,c`, `teleported to r,c`,
`teleport blocked at r,c`, `guard G moved to r,c`, `guard G reversed to DIR`,
`caught at r,c`, `won` and `limit reached`.

## Solving, analysis, generation and replays

- `solve(map, { allCoins })` returns the shortest winning move string, breaking
  ties in `N`, `E`, `S`, `W`, `.` order; with `allCoins` a win counts only after
  every coin is collected. It returns `null` when no such win exists.
- `analyze(map)` ignores guards, keys and the limit (doors are passable) and
  reports `reachable`, `unreachableCoins`, `unreachableKeys`,
  `unreachableExits`, `keyDeficit`, `idleGuards` and `shortestExit`.
- `generate({ seed, width, height, guards, coins, keys })` returns a canonical,
  deterministic map whose every coin can be collected before winning.
- `record(map, moves)` and `verify(map, replay)` bind moves and results to the
  canonical map digest and report each mismatch.

## Commands

| Command | Output | Exit codes |
|---|---|---|
| `validate <map>` | `ok WxH guards=G coins=C keys=K doors=D teleporters=T` | 0, 2 |
| `play <map> [--moves S]` | JSON summary | 0, 1, 2 |
| `render <map> [--moves S]` | board and `status=...` line (`X` marks a capture) | 0, 1, 2 |
| `trace <map> --moves S` | one line per turn | 0, 1, 2 |
| `solve <map> [--all-coins]` | moves or `unsolvable` | 0, 2, 3 |
| `analyze <map>` | JSON report | 0, 2 |
| `generate --seed N --size WxH [--guards G] [--coins C] [--keys K]` | map text | 0, 1 |
| `record <map> --moves S` | JSON replay | 0, 1, 2 |
| `verify <map> <replay>` | `verified` | 0, 1, 2, 4 |

Exit code 1 covers usage, unreadable files, invalid moves and invalid generate
options; 2 is an invalid map; 3 is an unsolvable map; 4 is a failed replay.
Sample maps live in `maps/`.
