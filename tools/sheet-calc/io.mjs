// Sheet text format, CSV import/export and value formatting.
import { MAX_COLUMN, MAX_ROW, compareAddresses, formatAddress, parseAddress, parseRange } from './parse.mjs';

const NUMBER_TEXT = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const QUOTED = /^"(?:[^"]|"")*"$/;

export class SheetError extends Error {
  constructor(errors) {
    super(errors.join('\n'));
    this.name = 'SheetError';
    this.errors = errors;
  }
}

export function formatNumber(number) {
  if (number === 0) return '0';
  return String(Number(number.toPrecision(15)));
}

const quote = (text) => `"${text.replaceAll('"', '""')}"`;
const isError = (value) => value !== null && typeof value === 'object' && typeof value.error === 'string';

export function formatValue(value) {
  if (value === null || value === undefined) return '';
  if (isError(value)) return value.error;
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return formatNumber(value);
  return quote(value);
}

// The value an unquoted sheet entry or CSV field stands for.
function literal(text) {
  if (/^(TRUE|FALSE)$/i.test(text)) return text.toUpperCase() === 'TRUE';
  if (NUMBER_TEXT.test(text)) {
    const number = Number(text);
    if (Number.isFinite(number)) return number === 0 ? 0 : number;
  }
  return text;
}

const isFormula = (content) => content !== null && typeof content === 'object' && typeof content.formula === 'string';

function readContent(content) {
  if (content.startsWith('=')) return { value: { formula: content.slice(1) } };
  if (content.startsWith('"')) {
    return QUOTED.test(content) ? { value: content.slice(1, -1).replaceAll('""', '"') } : { invalid: true };
  }
  return { value: literal(content) };
}

export function parseSheet(text) {
  const cells = {};
  const firstLine = {};
  const errors = [];
  String(text).replace(/^\uFEFF/, '').split(/\r?\n/).forEach((raw, index) => {
    const line = index + 1;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const colon = raw.indexOf(':');
    if (colon < 0) {
      errors.push(`line ${line}: missing ':'`);
      return;
    }
    const name = raw.slice(0, colon).trim();
    const position = parseAddress(name);
    if (!position) {
      errors.push(`line ${line}: invalid cell '${name}'`);
      return;
    }
    const address = formatAddress(position.col, position.row);
    const content = raw.slice(colon + 1).trim();
    if (!content) {
      errors.push(`line ${line}: missing value for ${address}`);
      return;
    }
    const read = readContent(content);
    if (read.invalid) {
      errors.push(`line ${line}: invalid string for ${address}`);
      return;
    }
    if (Object.hasOwn(firstLine, address)) {
      errors.push(`line ${line}: duplicate cell ${address} (first on line ${firstLine[address]})`);
      return;
    }
    firstLine[address] = line;
    cells[address] = read.value;
  });
  if (errors.length) throw new SheetError(errors);
  return cells;
}

// A string is written bare only when reading it back bare yields the same string.
const bareSafe = (text) => text !== '' && text === text.trim() && !/^[="]/.test(text) && literal(text) === text;

function formatContent(content) {
  if (isFormula(content)) return `=${content.formula}`;
  if (typeof content === 'number') return formatNumber(content);
  if (typeof content === 'boolean') return content ? 'TRUE' : 'FALSE';
  return bareSafe(content) ? content : quote(content);
}

export function formatSheet(cells) {
  const lines = Object.keys(cells).sort(compareAddresses).map((address) => `${address}: ${formatContent(cells[address])}`);
  return lines.length ? `${lines.join('\n')}\n` : '';
}

function csvField(value) {
  if (value === null || value === undefined) return '';
  if (isError(value)) return value.error;
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return formatNumber(value);
  return value === '' || /[",\r\n]/.test(value) || literal(value) !== value ? quote(value) : value;
}

export function exportCsv(values, range) {
  const bounds = parseRange(range);
  if (!bounds) throw new TypeError(`invalid range '${range}'`);
  const from = parseAddress(bounds.from);
  const to = parseAddress(bounds.to);
  const lines = [];
  for (let row = from.row; row <= to.row; row += 1) {
    const fields = [];
    for (let col = from.col; col <= to.col; col += 1) {
      const address = formatAddress(col, row);
      fields.push(csvField(Object.hasOwn(values, address) ? values[address] : null));
    }
    lines.push(fields.join(','));
  }
  return `${lines.join('\n')}\n`;
}

// Splits one CSV line into fields; quoted fields cannot span lines.
function parseCsvLine(line) {
  const fields = [];
  let index = 0;
  for (;;) {
    if (line[index] === '"') {
      let text = '';
      let cursor = index + 1;
      for (;;) {
        const quoteAt = line.indexOf('"', cursor);
        if (quoteAt < 0) return { error: 'unterminated quoted field' };
        text += line.slice(cursor, quoteAt);
        if (line[quoteAt + 1] !== '"') {
          index = quoteAt + 1;
          break;
        }
        text += '"';
        cursor = quoteAt + 2;
      }
      fields.push({ text, quoted: true });
      if (index === line.length) return { fields };
      if (line[index] !== ',') return { error: 'unexpected character after quoted field' };
      index += 1;
    } else {
      const comma = line.indexOf(',', index);
      const text = comma < 0 ? line.slice(index) : line.slice(index, comma);
      if (text.includes('"')) return { error: 'unexpected quote in unquoted field' };
      fields.push({ text, quoted: false });
      if (comma < 0) return { fields };
      index = comma + 1;
    }
  }
}

export function importCsv(text, at = 'A1') {
  const origin = parseAddress(at);
  if (!origin) throw new TypeError(`invalid cell '${at}'`);
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  const cells = {};
  const errors = [];
  lines.forEach((line, index) => {
    const parsed = parseCsvLine(line);
    if (parsed.error) {
      errors.push(`line ${index + 1}: ${parsed.error}`);
      return;
    }
    const row = origin.row + index;
    let outside = false;
    parsed.fields.forEach((field, offset) => {
      if (!field.quoted && field.text === '') return;
      const col = origin.col + offset;
      if (row > MAX_ROW || col > MAX_COLUMN) {
        outside = true;
        return;
      }
      cells[formatAddress(col, row)] = field.quoted ? field.text : literal(field.text);
    });
    if (outside) errors.push(`line ${index + 1}: data exceeds sheet bounds`);
  });
  if (errors.length) throw new SheetError(errors);
  return cells;
}
