// Formula and whole-sheet evaluation.
import { compareAddresses, FormulaError, parseAddress, parseFormula } from './parse.mjs';
import { callFunction, cleanNumber, isError, ReferenceRange, toNumber, toText } from './functions.mjs';
import { buildGraph, findCycles, recalcOrder } from './graph.mjs';

const error = (code) => ({ error: code });
const COMPARISONS = new Set(['=', '<>', '<', '<=', '>', '>=']);
const isFormula = (content) => content !== null && typeof content === 'object' && typeof content.formula === 'string';

const typeRank = (value) => (typeof value === 'number' ? 0 : typeof value === 'string' ? 1 : 2);
const blankLike = (value) => (typeof value === 'number' ? 0 : typeof value === 'string' ? '' : false);

// Numbers < text < booleans; text compares case-insensitively by upper-cased UTF-16 code units.
function compareValues(left, right) {
  if (left === null && right === null) return 0;
  const a = left === null ? blankLike(right) : left;
  const b = right === null ? blankLike(left) : right;
  if (typeRank(a) !== typeRank(b)) return Math.sign(typeRank(a) - typeRank(b));
  if (typeof a === 'string') {
    const upperA = a.toUpperCase();
    const upperB = b.toUpperCase();
    return upperA < upperB ? -1 : upperA > upperB ? 1 : 0;
  }
  return Math.sign(Number(a) - Number(b));
}

function compare(op, left, right) {
  if (isError(left)) return left;
  if (isError(right)) return right;
  const order = compareValues(left, right);
  switch (op) {
    case '=': return order === 0;
    case '<>': return order !== 0;
    case '<': return order < 0;
    case '<=': return order <= 0;
    case '>': return order > 0;
    default: return order >= 0;
  }
}

function arithmetic(op, left, right) {
  const a = toNumber(left);
  if (isError(a)) return a;
  const b = toNumber(right);
  if (isError(b)) return b;
  switch (op) {
    case '+': return cleanNumber(a + b);
    case '-': return cleanNumber(a - b);
    case '*': return cleanNumber(a * b);
    case '/': return b === 0 ? error('#DIV/0!') : cleanNumber(a / b);
    default: return a === 0 && b < 0 ? error('#DIV/0!') : cleanNumber(a ** b);
  }
}

function concatenate(left, right) {
  const a = toText(left);
  if (isError(a)) return a;
  const b = toText(right);
  return isError(b) ? b : a + b;
}

// A reference or range written directly as a function argument becomes an array of cell values.
function argument(node, lookup) {
  if (node.type === 'ref') return [lookup.value(node.ref)];
  if (node.type === 'range') return lookup.range(node.from, node.to);
  return evaluateNode(node, lookup);
}

function evaluateNode(node, lookup) {
  switch (node.type) {
    case 'number':
    case 'string':
    case 'boolean':
      return node.value;
    case 'ref':
      return lookup.value(node.ref);
    case 'range':
      return error('#VALUE!');
    case 'error':
      return error(node.error);
    case 'name':
      return error('#NAME?');
    case 'percent': {
      const number = toNumber(evaluateNode(node.operand, lookup));
      return isError(number) ? number : cleanNumber(number / 100);
    }
    case 'unary': {
      const number = toNumber(evaluateNode(node.operand, lookup));
      if (isError(number)) return number;
      return node.op === '-' ? cleanNumber(-number) : number;
    }
    case 'binary': {
      const left = evaluateNode(node.left, lookup);
      const right = evaluateNode(node.right, lookup);
      if (node.op === '&') return concatenate(left, right);
      if (COMPARISONS.has(node.op)) return compare(node.op, left, right);
      return arithmetic(node.op, left, right);
    }
    case 'call':
      return callFunction(node.name, node.args.map((arg) => argument(arg, lookup)));
    default:
      throw new TypeError(`unknown node type ${node.type}`);
  }
}

// A formula whose result is blank shows 0, like a spreadsheet cell that points at an empty cell.
const settle = (value) => (value === null || value === undefined ? 0 : typeof value === 'number' ? cleanNumber(value) : value);

function reader(values) {
  const value = (address) => (Object.hasOwn(values, address) ? values[address] ?? null : null);
  return {
    value,
    range(from, to) {
      const start = parseAddress(from), end = parseAddress(to);
      return new ReferenceRange((end.col - start.col + 1) * (end.row - start.row + 1), function* () {
        const addresses = Object.keys(values).filter((address) =>
          address === address.toUpperCase() && parseAddress(address));
        for (const address of addresses.sort(compareAddresses)) {
          const position = parseAddress(address);
          if (position.col >= start.col && position.col <= end.col &&
              position.row >= start.row && position.row <= end.row) yield value(address);
        }
      });
    },
  };
}

export function evaluateFormula(source, values = {}) {
  let tree;
  try {
    tree = parseFormula(source);
  } catch (problem) {
    if (problem instanceof FormulaError) return error('#PARSE!');
    throw problem;
  }
  return settle(evaluateNode(tree, reader(values)));
}

export function analyzeSheet(cells) {
  const trees = {};
  const parseErrors = {};
  for (const [address, content] of Object.entries(cells)) {
    trees[address] = null;
    if (!isFormula(content)) continue;
    try {
      trees[address] = parseFormula(content.formula);
    } catch (problem) {
      if (!(problem instanceof FormulaError)) throw problem;
      parseErrors[address] = { column: problem.column, message: problem.message };
    }
  }
  const graph = buildGraph(trees);
  const cycles = findCycles(graph);
  const values = {};
  for (const member of cycles.flat()) values[member] = error('#CYCLE!');
  const lookup = reader(values);
  for (const address of recalcOrder(graph)) {
    const content = cells[address];
    if (!isFormula(content)) values[address] = typeof content === 'number' ? cleanNumber(content) : content;
    else if (parseErrors[address]) values[address] = error('#PARSE!');
    else values[address] = settle(evaluateNode(trees[address], lookup));
  }
  return { values, graph, cycles, parseErrors };
}

export const evaluateSheet = (cells) => analyzeSheet(cells).values;
