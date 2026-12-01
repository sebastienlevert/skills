#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { MapError, describe, parseMap } from './map.mjs';
import { MoveError, parseMoves, render, run, summarize, trace } from './engine.mjs';
import { solve } from './solver.mjs';
import { analyze } from './analyze.mjs';
import { generate } from './generate.mjs';
import { record, verify } from './replay.mjs';

const usage = 'usage: vault-run <command> [options]; commands: validate, play, render, trace, solve, analyze, ' +
  'generate, record, verify';
const moves = { moves: { type: 'string' } };
const COMMANDS = {
  validate: { maps: 1 },
  play: { maps: 1, options: moves },
  render: { maps: 1, options: moves },
  trace: { maps: 1, options: moves, required: ['moves'] },
  solve: { maps: 1, options: { 'all-coins': { type: 'boolean' } } },
  analyze: { maps: 1 },
  generate: { maps: 0, options: { seed: { type: 'string' }, size: { type: 'string' }, guards: { type: 'string' },
    coins: { type: 'string' }, keys: { type: 'string' } }, required: ['seed', 'size'] },
  record: { maps: 1, options: moves, required: ['moves'] },
  verify: { maps: 2 },
};

const fail = (message, code) => {
  console.error(message);
  return code;
};

function generateCommand(values) {
  const size = values.size.match(/^(\d+)x(\d+)$/);
  const number = (value, fallback) => value === undefined ? fallback : /^\d+$/.test(value) ? Number(value) : NaN;
  try {
    process.stdout.write(generate({ seed: number(values.seed), width: size ? Number(size[1]) : NaN,
      height: size ? Number(size[2]) : NaN, guards: number(values.guards, 0), coins: number(values.coins, 1),
      keys: number(values.keys, 0) }));
    return 0;
  } catch (error) {
    return fail(`error: ${error.message}`, 1);
  }
}

function main(argv) {
  const [command, ...rest] = argv;
  const spec = COMMANDS[command];
  if (!spec) return fail(usage, 1);
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options: spec.options ?? {}, allowPositionals: true, strict: true });
  } catch {
    return fail(usage, 1);
  }
  const { values, positionals } = parsed;
  if (positionals.length !== spec.maps || (spec.required ?? []).some((name) => values[name] === undefined)) {
    return fail(usage, 1);
  }
  if (command === 'generate') return generateCommand(values);
  let text;
  try {
    text = readFileSync(positionals[0], 'utf8');
  } catch {
    return fail(`error: cannot read ${positionals[0]}`, 1);
  }
  let map;
  try {
    map = parseMap(text);
  } catch (error) {
    if (!(error instanceof MapError)) throw error;
    for (const message of error.errors) console.error(`error: ${message}`);
    return 2;
  }
  if (values.moves !== undefined) {
    try {
      parseMoves(values.moves);
    } catch (error) {
      if (!(error instanceof MoveError)) throw error;
      return fail(`error: ${error.message}`, 1);
    }
  }
  switch (command) {
    case 'validate':
      console.log(describe(map));
      return 0;
    case 'play':
      console.log(JSON.stringify(summarize(run(map, values.moves ?? ''))));
      return 0;
    case 'render':
      console.log(render(run(map, values.moves ?? '')));
      return 0;
    case 'trace':
      for (const line of trace(map, values.moves)) console.log(line);
      return 0;
    case 'solve': {
      const path = solve(map, { allCoins: Boolean(values['all-coins']) });
      console.log(path ?? 'unsolvable');
      return path ? 0 : 3;
    }
    case 'analyze':
      console.log(JSON.stringify(analyze(map)));
      return 0;
    case 'record':
      console.log(JSON.stringify(record(map, values.moves)));
      return 0;
    default: {
      let replay;
      try {
        replay = JSON.parse(readFileSync(positionals[1], 'utf8'));
      } catch {
        return fail(`error: cannot read replay ${positionals[1]}`, 1);
      }
      const result = verify(map, replay);
      if (result.ok) {
        console.log('verified');
        return 0;
      }
      for (const problem of result.problems) console.error(`error: ${problem}`);
      return 4;
    }
  }
}

process.exitCode = main(process.argv.slice(2));
