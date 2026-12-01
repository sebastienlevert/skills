#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { MapError, MoveError, describe, parseMap, parseMoves, render, run, solve, summarize } from './engine.mjs';

const usage = 'usage: vault-run <validate|play|render|solve> <map> [--moves <sequence>]';

function main(argv) {
  const [command, file, ...rest] = argv;
  const takesMoves = command === 'play' || command === 'render';
  if (!['validate', 'play', 'render', 'solve'].includes(command) || !file ||
      (rest.length && (!takesMoves || rest.length !== 2 || rest[0] !== '--moves'))) {
    console.error(usage);
    return 1;
  }
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    console.error(`error: cannot read ${file}`);
    return 1;
  }
  let map;
  try {
    map = parseMap(text);
  } catch (error) {
    if (!(error instanceof MapError)) throw error;
    for (const message of error.errors) console.error(`error: ${message}`);
    return 2;
  }
  if (command === 'validate') {
    console.log(describe(map));
    return 0;
  }
  if (command === 'solve') {
    const path = solve(map);
    console.log(path ?? 'unsolvable');
    return path ? 0 : 3;
  }
  try {
    parseMoves(rest[1] ?? '');
  } catch (error) {
    if (!(error instanceof MoveError)) throw error;
    console.error(`error: ${error.message}`);
    return 1;
  }
  const state = run(map, rest[1] ?? '');
  console.log(command === 'play' ? JSON.stringify(summarize(state)) : render(state));
  return 0;
}

process.exitCode = main(process.argv.slice(2));
