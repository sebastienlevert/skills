// Cell addresses, ranges and the formula tokenizer/parser.
export const MAX_COLUMN = 18278; // ZZZ
export const MAX_ROW = 9999;

const ADDRESS = /^([A-Za-z]{1,3})([1-9][0-9]{0,3})$/;
const REFERENCE_SHAPE = /^\$?([A-Za-z]+)\$?([0-9]+)$/;
const WORD = /^[A-Za-z_$][A-Za-z0-9_$]*/;
const NUMBER = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/;
const OPERATORS = ['<>', '<=', '>=', '=', '<', '>', '&', '+', '-', '*', '/', '^', '%'];
const PUNCTUATION = new Set(['(', ')', ',', ':']);
const LEVELS = [['=', '<>', '<', '<=', '>', '>='], ['&'], ['+', '-'], ['*', '/'], ['^']];

export class FormulaError extends Error {
  constructor(message, column) {
    super(message);
    this.name = 'FormulaError';
    this.column = column;
  }
}

export function columnNumber(letters) {
  let total = 0;
  for (const letter of letters.toUpperCase()) total = total * 26 + (letter.charCodeAt(0) - 64);
  return total;
}

export function columnName(number) {
  let name = '';
  for (let rest = number; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  }
  return name;
}

export function parseAddress(text) {
  const match = ADDRESS.exec(String(text));
  return match ? { col: columnNumber(match[1]), row: Number(match[2]) } : null;
}

export const formatAddress = (col, row) => `${columnName(col)}${row}`;

export function compareAddresses(left, right) {
  const a = parseAddress(left);
  const b = parseAddress(right);
  return a.row - b.row || a.col - b.col;
}

function corners(first, second) {
  const a = parseAddress(first);
  const b = parseAddress(second);
  if (!a || !b) return null;
  return {
    top: Math.min(a.row, b.row), bottom: Math.max(a.row, b.row),
    left: Math.min(a.col, b.col), right: Math.max(a.col, b.col),
  };
}

export function parseRange(text) {
  const parts = String(text).split(':');
  if (parts.length > 2) return null;
  const box = corners(parts[0], parts[1] ?? parts[0]);
  return box ? { from: formatAddress(box.left, box.top), to: formatAddress(box.right, box.bottom) } : null;
}

export function rangeCells(from, to) {
  const box = corners(from, to);
  if (!box) throw new TypeError(`invalid range ${from}:${to}`);
  const cells = [];
  for (let row = box.top; row <= box.bottom; row += 1) {
    for (let col = box.left; col <= box.right; col += 1) cells.push(formatAddress(col, row));
  }
  return cells;
}

function classifyWord(text, following) {
  if (following === '(') return { kind: 'func', name: text.toUpperCase() };
  if (/^(TRUE|FALSE)$/i.test(text)) return { kind: 'bool', value: text.toUpperCase() === 'TRUE' };
  const shape = REFERENCE_SHAPE.exec(text);
  if (shape) {
    const address = `${shape[1]}${shape[2]}`.toUpperCase();
    return parseAddress(address) ? { kind: 'ref', ref: address } : { kind: 'badref' };
  }
  return { kind: 'name', name: text.toUpperCase() };
}

function readString(source, start) {
  let index = start + 1;
  let value = '';
  for (;;) {
    const quote = source.indexOf('"', index);
    if (quote < 0) return null;
    value += source.slice(index, quote);
    if (source[quote + 1] !== '"') return { value, length: quote + 1 - start };
    value += '"';
    index = quote + 2;
  }
}

// Reads tokens left to right. A problem stops tokenizing and becomes an error
// token, so the parser reports it only when it actually reaches that position.
function tokenize(source) {
  const tokens = [];
  let index = 0;
  const push = (token, length) => {
    tokens.push({ ...token, text: source.slice(index, index + length), column: index + 1 });
    index += length;
  };
  const stop = (message) => {
    tokens.push({ kind: 'error', message, column: index + 1 });
    return tokens;
  };
  while (index < source.length) {
    const char = source[index];
    const rest = source.slice(index);
    if (char === ' ' || char === '\t') {
      index += 1;
      continue;
    }
    const number = NUMBER.exec(rest);
    const word = WORD.exec(rest);
    const operator = OPERATORS.find((candidate) => rest.startsWith(candidate));
    if (number) {
      const value = Number(number[0]);
      if (!Number.isFinite(value)) return stop(`invalid number '${number[0]}'`);
      push({ kind: 'number', value }, number[0].length);
    } else if (char === '"') {
      const string = readString(source, index);
      if (!string) return stop('unterminated string');
      push({ kind: 'string', value: string.value }, string.length);
    } else if (word) {
      push(classifyWord(word[0], source[index + word[0].length]), word[0].length);
    } else if (operator) {
      push({ kind: 'op', op: operator }, operator.length);
    } else if (PUNCTUATION.has(char)) {
      push({ kind: char }, 1);
    } else {
      return stop(`unexpected character '${char}'`);
    }
  }
  tokens.push({ kind: 'end', column: source.length + 1 });
  return tokens;
}

const refError = () => ({ type: 'error', error: '#REF!' });

export function parseFormula(source) {
  const tokens = tokenize(String(source));
  let position = 0;
  const peek = () => tokens[position];
  const next = () => tokens[position++];
  const isOperator = (token, set) => token.kind === 'op' && set.includes(token.op);

  const fail = (token) => {
    if (token.kind === 'error') throw new FormulaError(token.message, token.column);
    if (token.kind === 'end') throw new FormulaError('unexpected end of formula', token.column);
    throw new FormulaError(`unexpected '${token.text}'`, token.column);
  };

  // Binary levels from loosest (comparison) to tightest (^); all are left-associative.
  const binary = (level) => {
    if (level === LEVELS.length) return unary();
    let left = binary(level + 1);
    while (isOperator(peek(), LEVELS[level])) {
      const op = next().op;
      left = { type: 'binary', op, left, right: binary(level + 1) };
    }
    return left;
  };

  const unary = () => {
    if (isOperator(peek(), ['+', '-'])) {
      const op = next().op;
      return { type: 'unary', op, operand: unary() };
    }
    let node = primary();
    while (isOperator(peek(), ['%'])) {
      next();
      node = { type: 'percent', operand: node };
    }
    return node;
  };

  const reference = (token) => {
    if (peek().kind !== ':') return token.kind === 'ref' ? { type: 'ref', ref: token.ref } : refError();
    next();
    const end = next();
    if (end.kind !== 'ref' && end.kind !== 'badref') fail(end);
    if (token.kind === 'badref' || end.kind === 'badref') return refError();
    return { type: 'range', ...parseRange(`${token.ref}:${end.ref}`) };
  };

  const call = (token) => {
    next(); // the '(' that made this word a function name
    const args = [];
    if (peek().kind === ')') {
      next();
      return { type: 'call', name: token.name, args };
    }
    for (;;) {
      args.push(binary(0));
      const separator = next();
      if (separator.kind === ')') return { type: 'call', name: token.name, args };
      if (separator.kind !== ',') fail(separator);
    }
  };

  const primary = () => {
    const token = next();
    switch (token.kind) {
      case 'number':
        return { type: 'number', value: token.value };
      case 'string':
        return { type: 'string', value: token.value };
      case 'bool':
        return { type: 'boolean', value: token.value };
      case 'ref':
      case 'badref':
        return reference(token);
      case 'name':
        return { type: 'name', name: token.name };
      case 'func':
        return call(token);
      case '(': {
        const inner = binary(0);
        const close = next();
        if (close.kind !== ')') fail(close);
        return inner;
      }
      default:
        return fail(token);
    }
  };

  const tree = binary(0);
  if (peek().kind !== 'end') fail(peek());
  return tree;
}
