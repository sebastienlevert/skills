#!/usr/bin/env node
// Advisor mode: resolve the advisor model and build budgeted, read-only consult contracts.
import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const DEFAULTS = Object.freeze({ enabled: true, model: 'sol', effort: 'high', maxConsults: 3 });
export const CHECKPOINTS = Object.freeze({
  plan: 'Resolve the named open design question from the stated requirements and evidence. ' +
    'Identify the decisive assumption or simpler existing path; do not re-plan settled implementation details.',
  review: 'Passing acceptance is not quality approval. Investigate the named unresolved concern against the ' +
    'requirements, relevant diff, untracked files and changed tests. Trace the affected error path or ' +
    'cross-module boundary where relevant; do not re-audit the whole change or repeat validated checks. ' +
    'Report concrete file-backed defects with the smallest reproducing input or missing assertion, ' +
    'not speculative refactors or tests by count.',
  stuck: 'Diagnose why the repeated attempts failed from the evidence and propose the next most informative step.',
  decision: 'Choose between the options for a consequential or hard-to-reverse decision and explain the trade-off.',
});
const CONFIG_KEYS = Object.keys(DEFAULTS);
const PACKET_KEYS = ['id', 'checkpoint', 'checkout', 'question', 'context', 'options', 'evidence', 'paths'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

export function mergeConfig(override = {}) {
  if (!object(override) || Object.keys(override).some((key) => !CONFIG_KEYS.includes(key))) {
    throw new Error(`Invalid advisor configuration: allowed keys ${CONFIG_KEYS.join(', ')}`);
  }
  const config = { ...DEFAULTS, ...override };
  if (typeof config.enabled !== 'boolean' || !text(config.model, 100) || !EFFORTS.includes(config.effort) ||
      !Number.isInteger(config.maxConsults) || config.maxConsults < 1 || config.maxConsults > 10) {
    throw new Error('Invalid advisor configuration: enabled boolean, model selector or ID, effort, maxConsults 1-10');
  }
  return config;
}

export function loadConfig(checkout, configFile) {
  const file = configFile ?? (checkout ? `${checkout}/.workloom/advisor.json` : undefined);
  if (!file || (!configFile && !existsSync(file))) return mergeConfig();
  return mergeConfig(JSON.parse(readFileSync(file, 'utf8')));
}

export function catalogModels(catalog) {
  const list = Array.isArray(catalog) ? catalog
    : object(catalog) && catalog.source === 'native-sdk' && Array.isArray(catalog.models) ? catalog.models : null;
  if (!list?.length) throw new Error('A live host model catalog is required');
  return list.map((entry) => {
    if (typeof entry === 'string') return { id: entry };
    if (object(entry) && typeof entry.id === 'string') return { id: entry.id, efforts: entry.efforts };
    throw new Error('Invalid model catalog entry');
  });
}

const familyVersion = (id, family) => id.match(new RegExp(`^gpt-(\\d+(?:\\.\\d+)*)-${family}$`))?.[1]
  .split('.').map(Number);
const newer = (a, b) => {
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference) return difference;
  }
  return 0;
};

export function resolveAdvisor(config, catalog) {
  const models = catalogModels(catalog);
  const selected = /^[a-z]+$/.test(config.model)
    ? models.map((model) => ({ model, version: familyVersion(model.id, config.model) }))
      .filter((entry) => entry.version).sort((a, b) => newer(b.version, a.version))[0]?.model
    : models.find((model) => model.id === config.model);
  if (!selected) throw new Error(`No live catalog model matches advisor model '${config.model}'`);
  if (Array.isArray(selected.efforts) && !selected.efforts.includes(config.effort)) {
    throw new Error(`Advisor model ${selected.id} does not support effort '${config.effort}'`);
  }
  return { model: selected.id, reasoning_effort: config.effort };
}

function lines(value, max, length) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max || !value.every((entry) => text(entry, length))) return null;
  return value;
}

export function validatePacket(packet) {
  if (!object(packet)) throw new Error('Invalid advisor consult: expected a JSON object');
  const unknown = Object.keys(packet).filter((key) => !PACKET_KEYS.includes(key));
  if (unknown.length) {
    throw new Error(`Invalid advisor consult: unknown key(s) ${unknown.join(', ')}; allowed ${PACKET_KEYS.join(', ')}`);
  }
  const fields = { options: lines(packet.options, 8, 500), evidence: lines(packet.evidence, 12, 2400),
    paths: lines(packet.paths, 12, 300) };
  const problems = [];
  if (typeof packet.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(packet.id)) problems.push('id must be a slug');
  if (!Object.hasOwn(CHECKPOINTS, packet.checkpoint)) {
    problems.push(`checkpoint must be one of ${Object.keys(CHECKPOINTS).join(', ')}`);
  }
  if (typeof packet.checkout !== 'string' || !isAbsolute(packet.checkout) || !existsSync(packet.checkout)) {
    problems.push('checkout must be an existing absolute path');
  }
  if (!text(packet.question, 1000)) problems.push('question is required (at most 1000 characters)');
  if (!text(packet.context, 6000)) problems.push('context is required (at most 6000 characters)');
  for (const [key, value] of Object.entries(fields)) if (value === null) problems.push(`${key} must be a short list`);
  if (fields.paths?.some((path) => isAbsolute(path) || path.split(/[\\/]/).includes('..'))) {
    problems.push('paths must be repo-relative without ..');
  }
  if (problems.length) throw new Error(`Invalid advisor consult: ${problems.join('; ')}`);
  return { ...packet, ...fields };
}

function readLedger(file) {
  if (!file || !existsSync(file)) return { version: 1, consults: [] };
  const ledger = JSON.parse(readFileSync(file, 'utf8'));
  if (ledger?.version !== 1 || !Array.isArray(ledger.consults)) throw new Error('Invalid advisor ledger');
  return ledger;
}

function writeLedger(file, ledger) {
  writeFileSync(`${file}.tmp`, `${JSON.stringify(ledger, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

export function buildConsult(input, config, catalog, { ledger: ledgerFile } = {}) {
  const effective = mergeConfig(config);
  if (!effective.enabled) throw new Error('Advisor mode is off in the advisor configuration');
  const packet = validatePacket(input);
  const checkout = realpathSync(packet.checkout);
  try {
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: checkout, stdio: 'ignore' });
  } catch {
    throw new Error('Advisor consult checkout must be a Git work tree');
  }
  const request = resolveAdvisor(effective, catalog);
  const ledger = readLedger(ledgerFile);
  if (ledger.consults.length >= effective.maxConsults) {
    throw new Error(`Advisor budget exhausted (${ledger.consults.length}/${effective.maxConsults}); ` +
      'no further consults; continue from existing evidence or report the unresolved blocker. ' +
      'Do not claim an unperformed consult or waive project-required review');
  }
  const list = (label, values) => values.length ? `${label}:\n${values.map((value) => `- ${value}`).join('\n')}\n` : '';
  const prompt = `Advisor consult: ${packet.id} (${packet.checkpoint}).\n` +
    `You advise an executor model working in checkout: ${checkout}. Advise only: do not edit files, run ` +
    'state-changing commands, start agents, commit or publish. Read only the paths listed below plus git status ' +
    'and git diff. You do not see the executor transcript; rely on this packet.\n' +
    'Be brief in tool use: every turn re-reads your context, so read what you need in ONE batch of parallel ' +
    'calls, then answer; a review may make one targeted follow-up batch to settle a concrete uncertainty. ' +
    'Do not explore beyond the listed paths, run tests or re-derive what ' +
    'the packet already states.\n' +
    `Checkpoint: ${CHECKPOINTS[packet.checkpoint]}\n` +
    `Question: ${packet.question}\nContext:\n${packet.context}\n` +
    list('Options considered', packet.options) + list('Evidence', packet.evidence) +
    list('Paths you may read', packet.paths) +
    'Return at most 200 words: Recommendation (the decision and why); Risks or missed requirements (each with ' +
    'a file or requirement reference, or "No concerns"); Next steps (ordered); Confidence (high, medium or low).';
  if (ledgerFile) {
    ledger.consults.push({ id: packet.id, checkpoint: packet.checkpoint, at: new Date().toISOString() });
    writeLedger(ledgerFile, ledger);
  }
  return { route: 'advisor', taskId: packet.id, checkpoint: packet.checkpoint, request, prompt,
    used: ledgerFile ? ledger.consults.length : null, budget: effective.maxConsults,
    controller: `Pass request and prompt verbatim to one synchronous native task named "${packet.id}" (fill any ` +
      'name or description the host task tool requires), using a read-only agent type (for example explore) ' +
      'when the host offers one; its return is ' +
      'final, do not poll. Record one line "Advisor (checkpoint): advice -> action". The request, project rules ' +
      'and acceptance tests win over advice; the advisor never edits, tests or publishes.' };
}

export function ledgerStatus(config, ledgerFile) {
  const effective = mergeConfig(config);
  const ledger = readLedger(ledgerFile);
  return { enabled: effective.enabled, used: ledger.consults.length,
    remaining: Math.max(0, effective.maxConsults - ledger.consults.length), consults: ledger.consults };
}

export const usage = {
  status: 'usage',
  commands: {
    resolve: 'resolve --catalog <models.json> [--config <advisor.json>] [--checkout <dir>]  -> advisor model/effort and budget',
    consult: 'consult <packet.json> --catalog <models.json> --ledger <ledger.json> [--config <advisor.json>]  -> {request, prompt, controller}',
    status: 'status --ledger <ledger.json> [--config <advisor.json>] [--checkout <dir>]  -> consults used and remaining',
  },
  packet: { id: '<slug>', checkpoint: Object.keys(CHECKPOINTS).join('|'), checkout: '<absolute checkout>',
    question: '<required>', context: '<required summary; the advisor does not see your transcript>',
    options: ['<optional>'], evidence: ['<optional command and result>'], paths: ['<optional repo-relative path>'] },
};

function main(argv) {
  if (!argv.length || argv.some((value) => ['--help', '-h', 'help'].includes(value))) {
    console.log(JSON.stringify(usage));
    return 0;
  }
  try {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      catalog: { type: 'string' }, config: { type: 'string' }, ledger: { type: 'string' }, checkout: { type: 'string' },
    } });
    const [command, file] = positionals;
    const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
    if (command === 'resolve' && values.catalog && positionals.length === 1) {
      const config = loadConfig(values.checkout, values.config);
      console.log(JSON.stringify({ enabled: config.enabled, advisor: resolveAdvisor(config, read(values.catalog)),
        maxConsults: config.maxConsults }));
      return 0;
    }
    if (command === 'consult' && file && values.catalog && values.ledger && positionals.length === 2) {
      const packet = read(file);
      const config = loadConfig(typeof packet?.checkout === 'string' ? packet.checkout : undefined, values.config);
      console.log(JSON.stringify(buildConsult(packet, config, read(values.catalog), { ledger: values.ledger })));
      return 0;
    }
    if (command === 'status' && values.ledger && positionals.length === 1) {
      console.log(JSON.stringify(ledgerStatus(loadConfig(values.checkout, values.config), values.ledger)));
      return 0;
    }
    console.error(JSON.stringify({ status: 'error', error: 'Unknown command or missing options; run with --help' }));
    return 1;
  } catch (error) {
    console.error(JSON.stringify({ status: 'error', error: error.message }));
    return 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
