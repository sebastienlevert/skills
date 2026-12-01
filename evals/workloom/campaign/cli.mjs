import { pathToFileURL } from 'node:url';

export const USAGE = `Usage: npm run eval:campaign -- <command> [options]

Commands:
  prepare <spec.json> --out <dir> [--workspaces <dir>]
      Pin the clean harness HEAD, preflight the live model catalog (no model request),
      write per-case eval/experiment YAML and the rotated multi-arm trial manifest.
  run <dir>
      Run the remaining trials one at a time through the Vally CLI. Create
      <dir>/.pause-campaign to stop before the next trial. Any failure halts the
      campaign; there are no automatic outcome retries.
  status <dir>
      Print progress, budget, halt, pause and heartbeat state.
  reconcile <dir> --sequence <n> --as failed|excluded [--reserve <credits>] [--note <text>]
      failed:   count trial n as its arm's failed trial and continue at n+1.
      excluded: infrastructure failure; keep its credits charged, archive its
                results, reset its workspace slot and rerun it.
  report <dir> [--treatment <arm>] [--baseline <arm>] [--minimum-pairs <n>]
      Compare each other arm (or one treatment) against --baseline (default direct). When <dir>/quality.json
      exists, each arm also gets time, credits, tokens, functional boundary outcomes and
      a separate advisory review verdict.
  quality <dir> [--baseline <arm>] [--suite on|off] [--judge on|off] [--judge-model <id>] [--max-judge-credits <n>]
      Score finished trials into <dir>/quality.json (cached by workspace fingerprint): change
      scope and hygiene against the reference patch, the final gate receipt and, with --suite on
      (default), the reference commit's complete test suite run on a mirror of each workspace.
      --judge on adds a blind, tool-less pairwise review of every treatment trial against its
      matched baseline trial (default model claude-sonnet-5.5, capped by --max-judge-credits, 300).
  costs <dir>
      Attribute controller and worker credits to the preceding tool categories.
`;

const COMMANDS = {
  prepare: { positionals: 1, required: ['out'], optional: ['workspaces'] },
  run: { positionals: 1 },
  status: { positionals: 1 },
  reconcile: { positionals: 1, required: ['sequence', 'as'], optional: ['reserve', 'note'] },
  report: { positionals: 1, optional: ['treatment', 'baseline', 'minimum-pairs'] },
  quality: { positionals: 1, optional: ['baseline', 'suite', 'judge', 'judge-model', 'max-judge-credits'] },
  costs: { positionals: 1 },
};

export class UsageError extends Error {}

export function parseArguments(argv) {
  const [command, ...rest] = argv;
  if (!command) throw new UsageError('Missing command');
  if (['help', '--help', '-h'].includes(command)) return { command: 'help' };
  const definition = COMMANDS[command];
  if (!definition) throw new UsageError(`Unknown command: ${command}`);
  const positionals = [], flags = {};
  for (let index = 0; index < rest.length; index++) {
    const token = rest[index];
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const separator = token.indexOf('=');
    const name = token.slice(2, separator === -1 ? undefined : separator);
    const value = separator === -1 ? rest[++index] : token.slice(separator + 1);
    if (![...(definition.required ?? []), ...(definition.optional ?? [])].includes(name)) {
      throw new UsageError(`Unknown option for ${command}: --${name}`);
    }
    if (value === undefined || value === '' || (separator === -1 && value.startsWith('--'))) {
      throw new UsageError(`Missing value for --${name}`);
    }
    if (Object.hasOwn(flags, name)) throw new UsageError(`Duplicate option: --${name}`);
    flags[name] = value;
  }
  if (positionals.length !== definition.positionals) {
    throw new UsageError(`${command} expects ${definition.positionals} positional argument`);
  }
  for (const name of definition.required ?? []) {
    if (!Object.hasOwn(flags, name)) throw new UsageError(`${command} requires --${name}`);
  }
  const integer = (name) => {
    const value = Number(flags[name]);
    if (!/^\d+$/.test(flags[name]) || !Number.isSafeInteger(value) || value < 1) {
      throw new UsageError(`--${name} must be a positive integer`);
    }
    return value;
  };
  const options = { command, target: positionals[0] };
  if (command === 'prepare') Object.assign(options, { out: flags.out, workspaces: flags.workspaces });
  if (command === 'reconcile') {
    if (!['failed', 'excluded'].includes(flags.as)) throw new UsageError('--as must be failed or excluded');
    const reserve = flags.reserve === undefined ? 0 : Number(flags.reserve);
    if (!Number.isFinite(reserve) || reserve < 0) throw new UsageError('--reserve must be a non-negative number');
    Object.assign(options, { sequence: integer('sequence'), as: flags.as, reserve, note: flags.note ?? null });
  }
  if (command === 'report') {
    Object.assign(options, { treatment: flags.treatment, baseline: flags.baseline ?? 'direct',
      minimumPairs: flags['minimum-pairs'] === undefined ? 3 : integer('minimum-pairs') });
  }
  if (command === 'quality') {
    const toggle = (name, fallback) => {
      if (flags[name] === undefined) return fallback;
      if (!['on', 'off'].includes(flags[name])) throw new UsageError(`--${name} must be on or off`);
      return flags[name] === 'on';
    };
    Object.assign(options, { suite: toggle('suite', true), judge: toggle('judge', false), baseline: flags.baseline ?? 'direct',
      judgeModel: flags['judge-model'] ?? 'claude-sonnet-5.5',
      maxJudgeCredits: flags['max-judge-credits'] === undefined ? 300 : integer('max-judge-credits') });
  }
  return options;
}

export async function main(argv, { stdout = console.log, stderr = console.error } = {}) {
  let options;
  try { options = parseArguments(argv); } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    stderr(`${error.message}\n\n${USAGE}`);
    return 2;
  }
  if (options.command === 'help') {
    stdout(USAGE);
    return 0;
  }
  try {
    const commands = await import('./commands.mjs');
    const print = (value) => stdout(JSON.stringify(value, null, 2));
    switch (options.command) {
      case 'prepare':
        print(await commands.prepareCampaign({ specPath: options.target, out: options.out,
          workspaces: options.workspaces }));
        return 0;
      case 'run': {
        const outcome = await commands.runCampaign(options.target);
        return outcome.status === 'halted' ? 1 : 0;
      }
      case 'status':
        print(await commands.campaignStatus(options.target));
        return 0;
      case 'reconcile':
        print(await commands.reconcileCampaign(options.target, options));
        return 0;
      case 'report':
        print(await commands.reportCampaign(options.target, options));
        return 0;
      case 'quality':
        print(await commands.qualityCampaign(options.target, { ...options, log: (line) => stderr(line) }));
        return 0;
      case 'costs':
        for (const row of await commands.costsCampaign(options.target)) {
          stdout(JSON.stringify({ case: row.case, variant: row.variant, turns: row.controllerTurns,
            controllerCredits: row.controllerCredits, workers: row.workers.length,
            top: row.byPrecedingTool.slice(0, 6).map((bucket) =>
              `${bucket.category}:${bucket.turns}t/${bucket.credits}c`) }));
        }
        return 0;
    }
  } catch (error) {
    stderr(error.message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
