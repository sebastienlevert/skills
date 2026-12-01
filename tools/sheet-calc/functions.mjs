// Value coercion and the built-in function library.
import { formatNumber } from './io.mjs';

const NUMBER_TEXT = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const error = (code) => ({ error: code });

// Internal range arguments retain rectangle arity while iterating only defined cells.
export class ReferenceRange {
  constructor(length, values) {
    this.length = length;
    this.values = values;
  }

  [Symbol.iterator]() {
    return this.values();
  }
}

const isReference = (value) => Array.isArray(value) || value instanceof ReferenceRange;

export const isError = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && typeof value.error === 'string';

// Every number leaving the engine is finite and never -0.
export function cleanNumber(number) {
  if (!Number.isFinite(number)) return error('#VALUE!');
  return number === 0 ? 0 : number;
}

export function toNumber(value) {
  if (isError(value)) return value;
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') return cleanNumber(value);
  if (typeof value === 'boolean') return value ? 1 : 0;
  const text = value.trim();
  if (!NUMBER_TEXT.test(text)) return error('#VALUE!');
  return cleanNumber(Number(text));
}

export function toText(value) {
  if (isError(value)) return value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return formatNumber(value);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return value;
}

export function toBoolean(value) {
  if (isError(value)) return value;
  if (value === null || value === undefined) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const upper = value.toUpperCase();
  if (upper === 'TRUE') return true;
  if (upper === 'FALSE') return false;
  return error('#VALUE!');
}

// A reference argument (array) fills a scalar parameter only when it covers exactly one cell.
function scalar(arg) {
  if (!isReference(arg)) return arg ?? null;
  return arg.length === 1 ? arg[Symbol.iterator]().next().value ?? null : error('#VALUE!');
}

const scalarNumber = (arg) => toNumber(scalar(arg));
const scalarText = (arg) => toText(scalar(arg));

// Numbers from direct arguments (coerced) and reference arguments (numbers only).
function collectNumbers(args) {
  const numbers = [];
  for (const arg of args) {
    if (isReference(arg)) {
      for (const value of arg) {
        if (isError(value)) return value;
        if (typeof value === 'number') numbers.push(value);
      }
    } else {
      const number = toNumber(arg);
      if (isError(number)) return number;
      numbers.push(number);
    }
  }
  return numbers;
}

// Booleans from direct arguments (coerced) and reference arguments (booleans and numbers only).
function collectBooleans(args) {
  const booleans = [];
  for (const arg of args) {
    if (isReference(arg)) {
      for (const value of arg) {
        if (isError(value)) return value;
        if (typeof value === 'boolean') booleans.push(value);
        else if (typeof value === 'number') booleans.push(value !== 0);
      }
    } else {
      const boolean = toBoolean(arg);
      if (isError(boolean)) return boolean;
      booleans.push(boolean);
    }
  }
  return booleans.length ? booleans : error('#VALUE!');
}

const withNumbers = (reduce) => (args) => {
  const numbers = collectNumbers(args);
  return isError(numbers) ? numbers : reduce(numbers);
};

const withBooleans = (reduce) => (args) => {
  const booleans = collectBooleans(args);
  return isError(booleans) ? booleans : reduce(booleans);
};

function countNumbers(args) {
  let count = 0;
  for (const arg of args) {
    if (isReference(arg)) {
      for (const value of arg) if (typeof value === 'number') count += 1;
    }
    else if (typeof arg === 'number' || typeof arg === 'boolean') count += 1;
    else if (typeof arg === 'string' && !isError(toNumber(arg))) count += 1;
  }
  return count;
}

function countValues(args) {
  let count = 0;
  for (const arg of args) {
    for (const value of isReference(arg) ? arg : [arg]) {
      if (value !== null && value !== undefined) count += 1;
    }
  }
  return count;
}

// Half away from zero, applied after scaling to 15 significant digits.
function round(value, digits) {
  const places = Math.max(-15, Math.min(15, Math.trunc(digits)));
  const magnitude = Math.abs(value);
  const scaled = places >= 0 ? magnitude * 10 ** places : magnitude / 10 ** -places;
  if (!(scaled < 1e15)) return value;
  const whole = Math.round(Number(scaled.toPrecision(15)));
  const rounded = places >= 0 ? whole / 10 ** places : whole * 10 ** -places;
  return value < 0 ? -rounded : rounded;
}

function roundFunction([valueArg, digitsArg]) {
  const value = scalarNumber(valueArg);
  if (isError(value)) return value;
  const digits = scalarNumber(digitsArg);
  if (isError(digits)) return digits;
  return round(value, digits);
}

function ifFunction([conditionArg, whenTrue, whenFalse]) {
  const condition = toBoolean(scalar(conditionArg));
  if (isError(condition)) return condition;
  if (condition) return scalar(whenTrue);
  return whenFalse === undefined ? false : scalar(whenFalse);
}

function ifError([valueArg, fallback]) {
  const value = scalar(valueArg);
  return isError(value) ? scalar(fallback) : value;
}

function concat(args) {
  let text = '';
  for (const arg of args) {
    for (const value of isReference(arg) ? arg : [arg]) {
      const piece = toText(value);
      if (isError(piece)) return piece;
      text += piece;
    }
  }
  return text;
}

const slice = (pick) => ([textArg, countArg]) => {
  const text = scalarText(textArg);
  if (isError(text)) return text;
  const count = countArg === undefined ? 1 : scalarNumber(countArg);
  if (isError(count)) return count;
  const length = Math.trunc(count);
  if (length < 0) return error('#VALUE!');
  return pick(text, Math.min(length, text.length));
};

const unaryText = (transform) => ([arg]) => {
  const text = scalarText(arg);
  return isError(text) ? text : transform(text);
};

const unaryNumber = (transform) => ([arg]) => {
  const number = scalarNumber(arg);
  return isError(number) ? number : transform(number);
};

const sum = (numbers) => numbers.reduce((total, number) => total + number, 0);

// name: [minimum arguments, maximum arguments, implementation]
const FUNCTIONS = {
  SUM: [1, Infinity, withNumbers(sum)],
  AVERAGE: [1, Infinity, withNumbers((numbers) => numbers.length ? sum(numbers) / numbers.length : error('#DIV/0!'))],
  MIN: [1, Infinity, withNumbers((numbers) => numbers.length ? numbers.reduce((a, b) => Math.min(a, b)) : 0)],
  MAX: [1, Infinity, withNumbers((numbers) => numbers.length ? numbers.reduce((a, b) => Math.max(a, b)) : 0)],
  COUNT: [1, Infinity, countNumbers],
  COUNTA: [1, Infinity, countValues],
  IF: [2, 3, ifFunction],
  IFERROR: [2, 2, ifError],
  AND: [1, Infinity, withBooleans((booleans) => booleans.every(Boolean))],
  OR: [1, Infinity, withBooleans((booleans) => booleans.some(Boolean))],
  NOT: [1, 1, ([arg]) => {
    const boolean = toBoolean(scalar(arg));
    return isError(boolean) ? boolean : !boolean;
  }],
  ROUND: [2, 2, roundFunction],
  ABS: [1, 1, unaryNumber(Math.abs)],
  LEN: [1, 1, unaryText((text) => text.length)],
  UPPER: [1, 1, unaryText((text) => text.toUpperCase())],
  LOWER: [1, 1, unaryText((text) => text.toLowerCase())],
  CONCAT: [1, Infinity, concat],
  LEFT: [1, 2, slice((text, length) => text.slice(0, length))],
  RIGHT: [1, 2, slice((text, length) => text.slice(text.length - length))],
};

export const FUNCTION_NAMES = Object.freeze(Object.keys(FUNCTIONS));

export function callFunction(name, args) {
  const upper = String(name).toUpperCase();
  if (!Object.hasOwn(FUNCTIONS, upper)) return error('#NAME?');
  const [minimum, maximum, implementation] = FUNCTIONS[upper];
  if (args.length < minimum || args.length > maximum) return error('#VALUE!');
  const result = implementation(args);
  return typeof result === 'number' ? cleanNumber(result) : result;
}
