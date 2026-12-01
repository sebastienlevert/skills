# sheet-calc

A deterministic spreadsheet engine and CLI: a formula parser, a function
library, a dependency graph with cycle detection, whole-sheet evaluation with
spreadsheet error values, a line-based sheet format, CSV import/export and a
local command line. Every rule below is part of the contract. The modules use
only Node.js built-ins.

```text
npm run sheet-calc -- <command> [arguments]
```

## Modules

| Module | Exports | Uses |
|---|---|---|
| `parse.mjs` | `parseFormula`, `FormulaError`, `parseAddress`, `formatAddress`, `parseRange`, `rangeCells`, `compareAddresses`, `columnNumber`, `columnName`, `MAX_COLUMN`, `MAX_ROW` | — |
| `functions.mjs` | `callFunction`, `FUNCTION_NAMES`, `isError`, `toNumber`, `toText`, `toBoolean`, `cleanNumber` | `io.mjs` (`formatNumber`) |
| `graph.mjs` | `buildGraph`, `findCycles`, `recalcOrder`, `affected` | `parse.mjs` |
| `evaluate.mjs` | `evaluateFormula`, `evaluateSheet`, `analyzeSheet` | `parse.mjs`, `functions.mjs`, `graph.mjs` |
| `io.mjs` | `parseSheet`, `formatSheet`, `importCsv`, `exportCsv`, `formatNumber`, `formatValue`, `SheetError` | `parse.mjs` |
| `cli.mjs` | the `sheet-calc` command | all of the above |

## Values

A value is one of:

| Kind | Representation |
|---|---|
| number | a finite JavaScript number, never `-0` |
| text | a JavaScript string |
| boolean | `true` or `false` |
| blank | `null` (an empty cell) |
| error | a plain object with exactly one property, `{ error: '#DIV/0!' }` |

The error codes are `#DIV/0!`, `#VALUE!`, `#REF!`, `#NAME?`, `#PARSE!` and
`#CYCLE!`. `isError(value)` is true only for such objects (not for arrays).
Every number the engine returns (from coercion, operators, functions, sheet
and CSV reading, or evaluation) is finite and `-0` is returned as `0`.
`cleanNumber(n)` applies that rule: a non-finite `n` becomes `#VALUE!` and
`-0` becomes `0`.

## Addresses and ranges

A cell address is 1-3 column letters (`A`…`Z`, `AA`…`ZZ`, `AAA`…`ZZZ`, i.e.
columns 1-18278, bijective base 26) followed by a row 1-9999 written without
leading zeros. `parseAddress(text)` accepts letters in any case and returns
`{ col, row }`, or `null` for anything else (`A0`, `A01`, `A10000`, `AAAA1`,
`$A1`, `A1:B2`). `formatAddress(col, row)` returns the canonical upper-case
address (`formatAddress(28, 5)` is `AB5`). `columnNumber('AB')` is 28 and
`columnName(28)` is `AB`. `MAX_COLUMN` is 18278 and `MAX_ROW` is 9999.

Row-major order sorts by row, then by column: `compareAddresses(a, b)` is
negative, zero or positive accordingly (`A1`, `B1`, `AA1`, `A2`, `C9`, `C10`).

`parseRange(text)` accepts `X:Y` or a single address `X` (meaning `X:X`), in
any corner order, and returns the normalized `{ from, to }` where `from` is the
top-left and `to` the bottom-right cell (`parseRange('c3:a1')` is
`{ from: 'A1', to: 'C3' }`); anything else is `null`. `rangeCells(from, to)`
lists every address of the rectangle in row-major order.

## Formula syntax

`parseFormula(source)` parses the formula text **without** its leading `=`
and returns an abstract syntax tree. Columns are 1-based positions in
`source`.

### Tokens

- Spaces and tabs between tokens are ignored.
- **Number**: the longest match of `(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?`
  (`12`, `7.`, `.5`, `2.5E-2`), valued with `Number(text)`. An `e` that is
  not followed by digits is not part of the number (`1e` is the number `1`
  followed by the word `e`). A number literal that is not finite (`1e999`) is
  the error `invalid number '1e999'` at its column.
- **String**: double quotes; `""` inside stands for one `"`. A string without a
  closing quote is the error `unterminated string` at its opening quote.
- **Word**: a letter, `_` or `$` followed by letters, digits, `_` or `$`. A word
  is classified in this order:
  1. immediately followed by `(` (no space): a function name, upper-cased;
  2. `TRUE` or `FALSE` in any case: a boolean;
  3. reference-shaped (`$?letters$?digits`, e.g. `b2`, `$B$2`, `B$2`): a cell
     reference when its letters and digits form a valid address, otherwise an
     out-of-bounds reference (`A10000`, `ZZZZ1`, `A0`, `A01`);
  4. anything else: a name.
- **Operators**: `<>`, `<=`, `>=`, `=`, `<`, `>`, `&`, `+`, `-`, `*`, `/`, `^`,
  `%`, and the punctuation `(`, `)`, `,`, `:`.
- Any other character is the error `unexpected character 'C'`.

### Grammar and precedence

From loosest to tightest binding:

| Level | Operators | Associativity |
|---|---|---|
| comparison | `=` `<>` `<` `<=` `>` `>=` | left |
| concatenation | `&` | left |
| additive | `+` `-` | left |
| multiplicative | `*` `/` | left |
| power | `^` | left (`2^3^2` is `(2^3)^2`) |
| prefix | unary `+` `-` | right (they nest) |
| postfix | `%` | repeatable (`5%%`) |

Unary minus binds tighter than `^`, so `-2^2` is `(-2)^2` and `2^-1` is
`2^(-1)`; `%` binds tighter than unary minus, so `-50%` is `-(50%)`.

```text
formula    = comparison                       (the whole source, nothing after it)
comparison = concat   { ("=" | "<>" | "<" | "<=" | ">" | ">=") concat }
concat     = additive { "&" additive }
additive   = term     { ("+" | "-") term }
term       = power    { ("*" | "/") power }
power      = prefix   { "^" prefix }
prefix     = ("+" | "-") prefix | postfix
postfix    = primary  { "%" }
primary    = number | string | boolean | name
           | reference [ ":" reference ]
           | function "(" [ comparison { "," comparison } ] ")"
           | "(" comparison ")"
```

Primaries are numbers, strings, booleans, names, parenthesized expressions,
function calls `NAME(arg, ...)` with zero or more comma-separated expression
arguments (no empty arguments), cell references and ranges. A range is a
reference-shaped word, `:`, and another reference-shaped word (`A1:B3`,
`$a$1:b3`, `A1 : B3`); anything else after `:` is an error. Parentheses create
no node.

### Syntax tree

| Node | Shape |
|---|---|
| number | `{ type: 'number', value }` |
| string | `{ type: 'string', value }` |
| boolean | `{ type: 'boolean', value }` |
| reference | `{ type: 'ref', ref: 'B3' }` (upper case, `$` dropped) |
| range | `{ type: 'range', from: 'A1', to: 'C3' }` (normalized like `parseRange`) |
| out-of-bounds reference or range | `{ type: 'error', error: '#REF!' }` (either endpoint out of bounds) |
| name | `{ type: 'name', name: 'FOO' }` (upper case) |
| call | `{ type: 'call', name: 'SUM', args: [...] }` (upper case) |
| prefix | `{ type: 'unary', op: '-', operand }` |
| percent | `{ type: 'percent', operand }` |
| binary | `{ type: 'binary', op: '^', left, right }` |

Nodes have no other properties.

### Parse errors

A malformed formula throws `FormulaError` (`name` is `'FormulaError'`) with a
1-based `column` and one of these exact messages:

| Message | Column |
|---|---|
| `unexpected 'TEXT'` | the token that cannot appear there; `TEXT` is its source text |
| `unexpected end of formula` | `source.length + 1` |
| `unexpected character 'C'` | the character |
| `unterminated string` | the opening quote |
| `invalid number 'TEXT'` | the number |

The source is read left to right and the first problem reached is reported:
`1+*2 @` fails with `unexpected '*'` at column 3, not at `@`. Examples:
`SUM(1,)` is `unexpected ')'` at 7, `SUM (1)` is `unexpected '('` at 5 (the
space makes `SUM` a name), `A1:5` is `unexpected '5'` at 4, the empty formula
is `unexpected end of formula` at 1 and `=1` is `unexpected '='` at 1.

## Coercion

Numeric text is text matching `^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$` whose
`Number(text)` is finite.

| From | `toNumber` | `toText` | `toBoolean` |
|---|---|---|---|
| number | itself | `formatNumber` | `false` only for 0 |
| text | after JavaScript `trim()`, numeric text becomes `Number(text)`; anything else (including `''`) is `#VALUE!` | itself | `TRUE`/`FALSE` in any case (not trimmed); otherwise `#VALUE!` |
| boolean | 1 or 0 | `TRUE` or `FALSE` | itself |
| blank | 0 | `''` | `false` |
| error | the error | the error | the error |

## Operators

- Operands are evaluated left to right and coerced in that order; the first
  error met (an error operand or a failed coercion) is the result. So
  `1/0+"abc"` is `#DIV/0!` and `"abc"+1/0` is `#VALUE!`.
- `+ - * /` and `^` coerce with `toNumber` and compute with JavaScript
  arithmetic (`^` is `a ** b`). `x/0` is `#DIV/0!`, `0^n` with
  `n < 0` is `#DIV/0!`, `0^0` is 1, and any other result that is not finite
  (`(-8)^(1/3)`, `10^400`) is `#VALUE!`.
- Unary `-` and `+` and postfix `%` (divide by 100) coerce with `toNumber`;
  `+"5"` is 5.
- `&` coerces both operands with `toText` and joins them: `0.1+0.2&""` is `0.3`.
- Comparisons never coerce text to numbers. An error operand (left first) is
  the result. A blank compared with a number, text or boolean acts as `0`, `''`
  or `FALSE`; two blanks are equal. Different types order as numbers < text <
  booleans (`"1"=1` is FALSE, `TRUE>99` is TRUE, `1<2<3` is `TRUE<3`, FALSE).
  Numbers compare numerically, booleans as FALSE < TRUE, and text by comparing
  the `toUpperCase()` forms code unit by code unit (`"abc"="ABC"`, and `"_"<"a"`
  is FALSE because `_` sorts after `A`).
- A reference evaluates to the cell's value (blank for undefined cells); a
  range anywhere except directly as a function argument is `#VALUE!`
  (`=A1:A2`, `A1:A2+1`). A name is `#NAME?`; an out-of-bounds reference or
  range is `#REF!`.

## Functions

`callFunction(name, args)` looks the name up case-insensitively. An unknown
name is `#NAME?` and a wrong argument count is `#VALUE!`, both decided before
any argument is looked at. Each argument is either:

- a **direct argument**: a value; or
- a **reference argument**: an array of the values of the cells a reference or
  range covers, in row-major order, with `null` for blank cells. The evaluator
  passes a reference written directly as an argument (`SUM(A1)`) as a
  one-element array and a range (`SUM(A1:B2)`) as an array of all its cells.

A **scalar parameter** takes a direct argument as-is and a reference argument
only when it has exactly one element (that element is used, `A1:A1` behaves
like `A1`); a longer array is `#VALUE!`. Scalar parameters are resolved and
coerced left to right, and the first error is the result. Any number result
goes through `cleanNumber`.

| Function | Arguments | Rule |
|---|---|---|
| `SUM`, `AVERAGE`, `MIN`, `MAX` | 1+ | Direct arguments go through `toNumber` (so `"3"` counts as 3, `TRUE` as 1, blank as 0, `"x"` is `#VALUE!`); in reference arguments only numbers count and text, booleans and blanks are ignored. The first error in argument order (row-major inside arrays) is the result. Numbers are summed left to right in argument order; `AVERAGE` divides that sum by the count. `SUM` of nothing is 0; `AVERAGE` of nothing is `#DIV/0!`; `MIN`/`MAX` of nothing is 0. |
| `COUNT` | 1+ | Counts direct numbers, booleans and text accepted by `toNumber`, and numbers in reference arguments. Never an error. |
| `COUNTA` | 1+ | Counts every non-blank value, errors included, direct or referenced. Never an error. |
| `IF` | 2-3 | Condition: scalar, `toBoolean`. Result: the chosen branch as a scalar (an error in the other branch is ignored); without a third argument a false condition gives `FALSE`. A blank branch result stays blank. |
| `IFERROR` | 2 | The first argument as a scalar if it is not an error (a multi-cell range there is the error `#VALUE!` and is caught), otherwise the second as a scalar. |
| `AND`, `OR` | 1+ | Direct arguments go through `toBoolean`; in reference arguments booleans and numbers (non-zero is true) count and text and blanks are ignored. The first error wins even when the answer is already known. No counted value at all is `#VALUE!`. |
| `NOT` | 1 | Scalar, `toBoolean`, negated. |
| `ROUND` | 2 | `ROUND(x, d)`: both scalars via `toNumber`; `d` is truncated toward zero and clamped to -15…15. Let `s = abs(x)·10^d` (for `d < 0`, `abs(x)/10^-d`). If `s ≥ 10^15`, `x` is returned unchanged; otherwise `s` is first rounded to 15 significant digits (`Number(s.toPrecision(15))`, absorbing binary error), then rounded half up to an integer `w`, and the result is `w/10^d` (for `d < 0`, `w·10^-d`) with the sign of `x`. `ROUND(2.675, 2)` is 2.68, `ROUND(-2.5, 0)` is -3, `ROUND(1234.5, -2)` is 1200. |
| `ABS` | 1 | Scalar via `toNumber`. |
| `LEN` | 1 | Scalar via `toText`; JavaScript string length. |
| `UPPER`, `LOWER` | 1 | Scalar via `toText`; `toUpperCase()` / `toLowerCase()`. |
| `CONCAT` | 1+ | Every direct value and every array element via `toText` (blank is `''`), joined; the first error wins. |
| `LEFT`, `RIGHT` | 1-2 | Text scalar via `toText`; count scalar via `toNumber`, default 1, truncated toward zero; a negative count is `#VALUE!`; a count beyond the length returns the whole text. |

`FUNCTION_NAMES` lists the 19 names above.

## Dependency graph

`buildGraph(formulas)` takes an object mapping **every defined cell** to its
formula syntax tree, or `null` for constants and formulas that failed to
parse. It returns `{ precedents, dependents }`, two objects with a key for
every defined cell. A formula's precedents are the defined cells it references
directly or through a range; undefined cells are never graph nodes, and every
reference counts, including ones in `IF` branches that are not taken (the
graph is static). Lists are de-duplicated and sorted row-major, and `dependents`
is the exact inverse of `precedents`. A cell that references itself is its own
precedent and dependent.

`findCycles(graph)` returns every strongly connected component with more than
one cell, plus every cell that is its own precedent, each sorted row-major, the
list sorted by first member.

`recalcOrder(graph)` returns every defined cell that is not a cycle member,
each after all of its non-cycle precedents; cycle members count as already
settled. Whenever several cells are ready, the first in row-major order goes
next. For `A1: 1`, `B1: =C1`, `C1: =A1+1`, `A2: =B1`, `C2: 5` the order is `A1,
C1, B1, A2, C2`.

`affected(graph, address)` returns every cell reachable through dependents
(transitively), excluding `address` itself, sorted row-major.

## Evaluation

A sheet is a plain object mapping canonical addresses to cell contents: a
number, a string, a boolean, or `{ formula: 'text after =' }` for a formula.

`evaluateSheet(cells)` returns an object with a value for every defined cell.
`analyzeSheet(cells)` returns `{ values, graph, cycles, parseErrors }`, where
`cycles` is `findCycles(graph)` and `parseErrors` maps each formula cell that
failed to parse to `{ column, message }` from its `FormulaError`.

1. Constants evaluate to themselves.
2. A formula that fails to parse is `#PARSE!` and has no precedents.
3. Every cycle member is `#CYCLE!`, whatever its formula (an `IFERROR` inside
   a cycle does not help).
4. Every other formula is evaluated in `recalcOrder`. Cycle members and parse
   failures are ordinary error values to their dependents: they propagate
   through operators and functions like any error and `IFERROR` catches them.
5. A formula whose result is blank (`=C9` for an empty `C9`) is 0.

`evaluateFormula(source, values = {})` evaluates one formula (without `=`)
against an object of already computed cell values (missing cells are blank),
returning `#PARSE!` when it does not parse and 0 for a blank result.

## Formatting

`formatNumber(n)` returns `0` for both zeros; otherwise it rounds to 15
significant digits and prints the shortest form that reads back as that
rounded number, which is JavaScript's `String(Number(n.toPrecision(15)))`: no
trailing zeros or trailing point, and exponent form (`1e+21`, `1.5e-7`) only
below 1e-6 or from 1e21 up. Examples: `0.1+0.2` is `0.3`, `1/3` is
`0.333333333333333`, `2/3` is `0.666666666666667`, `2.50` is `2.5`,
`123456789012345678` is `123456789012346000`, `0.000001` is `0.000001`.

`formatValue(value)` is the display form used by the CLI: numbers through
`formatNumber`, `TRUE`/`FALSE`, the error code, `''` for blank, and text in
double quotes with inner quotes doubled (`a "q"` becomes `"a ""q"""`).

## Sheet files

Sheet files are UTF-8 text with LF or CRLF line endings and an optional BOM.
`parseSheet(text)` returns the cells object; `formatSheet(cells)` writes it.

- Blank lines and lines whose first non-blank character is `#` are ignored.
- Every other line is `ADDRESS: CONTENT`, split at the first `:`. The address
  is trimmed and may use any case; it is stored in canonical form. The content
  is trimmed and then read as:
  - `=` followed by formula text (`{ formula }` holding the rest of the
    trimmed content after `=`, possibly empty);
  - a double-quoted string with `""` escapes, which must span the whole
    content (any text, including `""`, numbers or a leading `=`);
  - `TRUE` or `FALSE` in any case: a boolean;
  - numeric text (see Coercion): a number (`007` is 7; `1e999` stays text);
  - anything else: that text.
- Invalid lines are all reported, in line order, through `SheetError`
  (`name` `'SheetError'`, `errors` the message list). Each line reports at
  most its first problem, checked in this order:
  - `line N: missing ':'`
  - `line N: invalid cell 'TEXT'` (the trimmed text before `:`)
  - `line N: missing value for A1`
  - `line N: invalid string for A1`
  - `line N: duplicate cell A1 (first on line M)` (only lines without an
    earlier problem define a cell)

`formatSheet` writes one `ADDRESS: CONTENT` line per cell in row-major order
and a final newline (`''` for no cells): numbers through `formatNumber`,
`TRUE`/`FALSE`, `=` plus formula text, and text bare unless it is empty, has
leading or trailing whitespace, starts with `=` or `"`, or would read back as
a number or boolean, in which case it is quoted with `"` doubled. Strings never
contain line breaks, since neither file format can hold them.

## CSV

`exportCsv(values, range)` writes the values of a range (as for
`parseRange`) as CSV: one line per row, LF line endings, a final newline, one
field per column. Blank or undefined cells are empty fields; numbers use
`formatNumber`; booleans are `TRUE`/`FALSE`; errors are their code. Text is
quoted (inner `"` doubled) when it is empty, contains `,`, `"`, CR or LF, or
would read back as a number or boolean; otherwise it is written as-is.

`importCsv(text, at = 'A1')` reads CSV into cells whose top-left is the
address `at`. A BOM is dropped, lines end with LF or CRLF, and a final line
break does not start a record. Each line is one record (an empty line is a
record with no data); fields are separated by commas. A field that starts with
`"` is quoted: it runs to the next lone `"`, `""` is a literal quote, it cannot
span lines and must be followed by `,` or the end of the line. A quoted field
is always text (even `""` or `"7"`). An unquoted field is not trimmed: `TRUE`
or `FALSE` in any case is a boolean, numeric text is a number, and anything
else (including `=1+1` or ` 12 `) is text; an empty unquoted field leaves its
cell undefined. Field `j` of record `i` (both from 0) lands `i` rows below and `j`
columns right of `at`. All problems are thrown as one `SheetError`, at most one
per line:

- `line N: unterminated quoted field`
- `line N: unexpected character after quoted field`
- `line N: unexpected quote in unquoted field`
- `line N: data exceeds sheet bounds` (a non-empty field past `ZZZ` or row 9999)

Because export quotes text that would otherwise change type, exporting and
re-importing keeps numbers, booleans and text intact; errors come back as text.

## Commands

Arguments are validated before files are read. Cell and range arguments
accept any letter case. Results go to stdout; usage and `error:` messages go
to stderr.

| Command | Output (stdout) | Exit codes |
|---|---|---|
| `eval <sheet>` | one `ADDRESS = VALUE` line per defined cell in row-major order, `VALUE` from `formatValue` | 0, 1, 2 |
| `get <sheet> <cell>` | the cell's `formatValue` (an empty line for an undefined cell) | 0, 1, 2 |
| `deps <sheet> <cell>` | `precedents: A1, B2`, `dependents: …` and `affected: …` lines (`(none)` when empty) | 0, 1, 2 |
| `check <sheet>` | `ok cells=C formulas=F`, or one line per error-valued cell and `problems=K` | 0, 1, 2, 3 |
| `export <sheet> <range>` | `exportCsv` of the evaluated values | 0, 1, 2 |
| `import <csv> [--at <cell>]` | `formatSheet` of `importCsv` (default `--at A1`) | 0, 1, 2 |

`check` problem lines, in row-major order, are `A1: #DIV/0!`, with the detail
`A1: #PARSE! (col 3: unexpected '*')` for a formula that does not parse and
`A1: #CYCLE! (cycle: A1, B1)` for a cycle member. Dependents of those cells
show only their code.

Exit codes:

- **1**: usage (`usage: sheet-calc <command> [options]; commands: eval, get,
  deps, check, export, import` on stderr for an unknown command, unknown
  option, missing option value or wrong number of arguments),
  `error: cannot read PATH`, `error: invalid cell 'TEXT'`,
  `error: invalid range 'TEXT'` and `error: cell A1 is not defined` (`deps`
  on an undefined cell).
- **2**: an invalid sheet or CSV file, with one `error: MESSAGE` line per
  problem on stderr.
- **3**: `check` found at least one error value.

## Examples

`examples/` holds sample sheets: `budget.sheet` and `grades.sheet` pass
`check`; `loops.sheet` demonstrates a cycle, its dependents, a parse error and
`IFERROR` recovery.

```text
npm run sheet-calc -- eval tools/sheet-calc/examples/budget.sheet
npm run sheet-calc -- check tools/sheet-calc/examples/loops.sheet
npm run sheet-calc -- export tools/sheet-calc/examples/grades.sheet A1:C4
```
