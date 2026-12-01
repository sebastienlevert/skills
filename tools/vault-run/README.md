# vault-run

A deterministic grid heist game with a rules engine and a local CLI. Every rule
below is part of the contract; there is no randomness.

```text
npm run vault-run -- <validate|play|render|solve> <map> [--moves <sequence>]
```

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

## Turn rules

Moves are `N`, `E`, `S`, `W` and `.` (wait), case-insensitive. Each move is one
turn, even when blocked:

1. The player steps into the target cell unless it is outside the grid, a wall,
   or a locked door while holding no key. Entering a door spends one key and
   opens it to floor. Entering a key or coin collects it (coins score 10).
2. Walking into a guard loses immediately (`caught`).
3. Reaching an exit wins before guards move; the bonus is `limit - turns`.
4. Guards then move one cell in reading order (top to bottom, left to right).
   A guard blocked by the edge, a wall, a locked door or another guard reverses
   and stays put. Guards walk over keys, coins and exits.
5. A guard ending on the player loses (`caught`); reaching the limit loses
   (`limit`). Moves after the game ends are ignored.

## Commands

- `validate <map>` prints `ok WxH guards=G coins=C keys=K doors=D`, or one
  `error:` line per problem with exit code 2.
- `play <map> --moves <sequence>` prints the JSON summary
  `{status, reason, turns, score, keys, coins, position}`.
- `render <map> [--moves <sequence>]` prints the board (`X` marks a capture)
  and a `status=...` line.
- `solve <map>` prints the shortest winning sequence, breaking ties in
  `N`, `E`, `S`, `W`, `.` order, or `unsolvable` with exit code 3.

Usage, unreadable map and invalid move errors exit with code 1. Sample maps
live in `maps/`.
