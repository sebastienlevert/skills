#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { compareAddresses, formatAddress, parseAddress, parseRange } from './parse.mjs';
import { affected } from './graph.mjs';
import { analyzeSheet } from './evaluate.mjs';
import { SheetError, exportCsv, formatSheet, formatValue, importCsv, parseSheet } from './io.mjs';

const usage = 'usage: sheet-calc <command> [options]; commands: eval, get, deps, check, export, import';

// Positional arguments per command; the second one, when present, is validated before any file is read.
const COMMANDS = {
  eval: { positionals: ['file'] },
  get: { positionals: ['file', 'cell'] },
  deps: { positionals: ['file', 'cell'] },
  check: { positionals: ['file'] },
  export: { positionals: ['file', 'range'] },
  import: { positionals: ['file'], options: { at: { type: 'string' } } },
};

const fail = (message, code) => {
  console.error(message);
  return code;
};

const list = (addresses) => (addresses.length ? addresses.join(', ') : '(none)');

function normalizeCell(text) {
  const position = parseAddress(text);
  return position ? formatAddress(position.col, position.row) : null;
}

function readInput(path) {
  try {
    return { text: readFileSync(path, 'utf8') };
  } catch {
    return { code: fail(`error: cannot read ${path}`, 1) };
  }
}

function invalidInput(problem) {
  if (!(problem instanceof SheetError)) throw problem;
  for (const message of problem.errors) console.error(`error: ${message}`);
  return 2;
}

function check(cells, analysis) {
  const { values, cycles, parseErrors } = analysis;
  const cycleOf = new Map(cycles.flatMap((cycle) => cycle.map((member) => [member, cycle])));
  const lines = [];
  for (const address of Object.keys(values).sort(compareAddresses)) {
    const value = values[address];
    if (value === null || typeof value !== 'object') continue;
    let line = `${address}: ${value.error}`;
    if (parseErrors[address]) line += ` (col ${parseErrors[address].column}: ${parseErrors[address].message})`;
    else if (cycleOf.has(address)) line += ` (cycle: ${cycleOf.get(address).join(', ')})`;
    lines.push(line);
  }
  if (!lines.length) {
    const formulas = Object.values(cells).filter((content) => content !== null && typeof content === 'object').length;
    console.log(`ok cells=${Object.keys(cells).length} formulas=${formulas}`);
    return 0;
  }
  for (const line of lines) console.log(line);
  console.log(`problems=${lines.length}`);
  return 3;
}

function run(command, file, argument) {
  const input = readInput(file);
  if (input.code !== undefined) return input.code;
  let cells;
  try {
    cells = parseSheet(input.text);
  } catch (problem) {
    return invalidInput(problem);
  }
  const analysis = analyzeSheet(cells);
  const { values, graph } = analysis;
  switch (command) {
    case 'eval':
      for (const address of Object.keys(values).sort(compareAddresses)) {
        console.log(`${address} = ${formatValue(values[address])}`);
      }
      return 0;
    case 'get':
      console.log(formatValue(Object.hasOwn(values, argument) ? values[argument] : null));
      return 0;
    case 'deps':
      if (!Object.hasOwn(cells, argument)) return fail(`error: cell ${argument} is not defined`, 1);
      console.log(`precedents: ${list(graph.precedents[argument])}`);
      console.log(`dependents: ${list(graph.dependents[argument])}`);
      console.log(`affected: ${list(affected(graph, argument))}`);
      return 0;
    case 'check':
      return check(cells, analysis);
    default:
      process.stdout.write(exportCsv(values, argument));
      return 0;
  }
}

function main(argv) {
  const [command, ...rest] = argv;
  const spec = Object.hasOwn(COMMANDS, command ?? '') ? COMMANDS[command] : null;
  if (!spec) return fail(usage, 1);
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options: spec.options ?? {}, allowPositionals: true, strict: true });
  } catch {
    return fail(usage, 1);
  }
  const { values, positionals } = parsed;
  if (positionals.length !== spec.positionals.length) return fail(usage, 1);
  const [file, raw] = positionals;
  if (command === 'import') {
    const at = values.at ?? 'A1';
    if (!normalizeCell(at)) return fail(`error: invalid cell '${at}'`, 1);
    const input = readInput(file);
    if (input.code !== undefined) return input.code;
    try {
      process.stdout.write(formatSheet(importCsv(input.text, at)));
      return 0;
    } catch (problem) {
      return invalidInput(problem);
    }
  }
  let argument;
  if (spec.positionals[1] === 'cell') {
    argument = normalizeCell(raw);
    if (!argument) return fail(`error: invalid cell '${raw}'`, 1);
  } else if (spec.positionals[1] === 'range') {
    const range = parseRange(raw);
    if (!range) return fail(`error: invalid range '${raw}'`, 1);
    argument = `${range.from}:${range.to}`;
  }
  return run(command, file, argument);
}

process.exitCode = main(process.argv.slice(2));
