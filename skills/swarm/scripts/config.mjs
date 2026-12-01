import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const roles = ['coordinator', 'implementation', 'research', 'review', 'proof'];
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const efforts = new Set(['inherit', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const tiers = new Set(['inherit', 'default', 'long_context']);
const modelId = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9_.:/-]{0,127}$/i.test(value);
const bounded = (value, max) => Number.isSafeInteger(value) && value >= 1 && value <= max;

export function validateConfig(config) {
  if (!object(config) || Object.keys(config).some((key) =>
    !['version', 'enabled', 'priority', 'maxConcurrency', 'maxTotalAgents', 'roles'].includes(key)) ||
    (config.version !== undefined && config.version !== 1) ||
    (config.enabled !== undefined && !['auto', 'off'].includes(config.enabled)) ||
    (config.priority !== undefined && !['cost', 'time'].includes(config.priority)) ||
    (config.maxConcurrency !== undefined && !bounded(config.maxConcurrency, 64)) ||
    (config.maxTotalAgents !== undefined && config.maxTotalAgents !== null && !bounded(config.maxTotalAgents, 256)) ||
    (config.roles !== undefined && !object(config.roles))) throw new Error('Invalid swarm configuration');
  for (const [role, settings] of Object.entries(config.roles ?? {})) {
    if (!roles.includes(role) || !object(settings) ||
      Object.keys(settings).some((key) => !['model', 'effort', 'contextTier'].includes(key)) ||
      (settings.model !== undefined && !modelId(settings.model)) ||
      (settings.effort !== undefined && !efforts.has(settings.effort)) ||
      (settings.contextTier !== undefined && !tiers.has(settings.contextTier))) {
      throw new Error('Invalid swarm role settings');
    }
  }
  return config;
}

export function mergeConfig(...layers) {
  const result = { version: 1, enabled: 'auto', priority: 'cost', maxConcurrency: 4, maxTotalAgents: null,
    roles: Object.fromEntries(roles.map((role) => [role, {
      model: ['coordinator', 'review'].includes(role) ? 'sol' : 'luna', effort: 'high', contextTier: 'inherit',
    }])) };
  for (const layer of layers) {
    if (layer === undefined || layer === null) continue;
    validateConfig(layer);
    for (const key of ['enabled', 'priority', 'maxConcurrency', 'maxTotalAgents']) {
      if (Object.hasOwn(layer, key)) result[key] = layer[key];
    }
    for (const [role, settings] of Object.entries(layer.roles ?? {})) {
      result.roles[role] = { ...result.roles[role], ...settings };
    }
  }
  return result;
}

export function loadConfig(root, { userFile = join(homedir(), '.copilot', 'workloom', 'swarm.json'),
  repoFile = join(root, '.workloom', 'swarm.json'), configFile } = {}) {
  const read = (file) => {
    if (!file || !existsSync(file)) return undefined;
    const bytes = readFileSync(file);
    if (bytes.length > 64 * 1024) throw new Error('Swarm configuration exceeds 64 KiB');
    try { return JSON.parse(bytes); } catch { throw new Error('Invalid swarm configuration JSON'); }
  };
  if (configFile && !existsSync(configFile)) throw new Error('Requested swarm configuration is missing');
  return mergeConfig(read(userFile), read(repoFile), read(configFile));
}

export function resolveModels(config, catalog) {
  config = mergeConfig(config);
  if (object(catalog) && Array.isArray(catalog.models)) {
    if (catalog.source !== undefined && catalog.source !== 'native-sdk') {
      throw new Error('A live host model catalog is required');
    }
    catalog = catalog.models;
  }
  if (!Array.isArray(catalog) || !catalog.length || catalog.length > 4096) {
    throw new Error('A live host model catalog is required');
  }
  const entries = catalog.map((entry) => typeof entry === 'string' ? { id: entry } : entry);
  if (entries.some((entry) => !object(entry) || !modelId(entry.id) ||
    (entry.efforts !== undefined && (!Array.isArray(entry.efforts) || entry.efforts.some((value) => !efforts.has(value)))) ||
    (entry.contextTiers !== undefined && (!Array.isArray(entry.contextTiers) || entry.contextTiers.some((value) => !tiers.has(value))))) ||
    new Set(entries.map((entry) => entry.id)).size !== entries.length) throw new Error('Invalid live model catalog');
  const compare = (a, b) => {
    const av = a.id.match(/^gpt-([\d.]+)-/)[1].split('.').map(Number);
    const bv = b.id.match(/^gpt-([\d.]+)-/)[1].split('.').map(Number);
    for (let i = 0; i < Math.max(av.length, bv.length); i++) {
      const difference = (bv[i] ?? 0) - (av[i] ?? 0);
      if (difference) return difference;
    }
    return a.id.localeCompare(b.id);
  };
  return Object.fromEntries(roles.map((role) => {
    const settings = config.roles[role];
    const family = ['sol', 'luna'].includes(settings.model);
    const selected = settings.model === 'inherit' ? null : family ?
      entries.filter((entry) => new RegExp(`^gpt-\\d+(?:\\.\\d+)*-${settings.model}$`).test(entry.id)).sort(compare)[0] :
      entries.find((entry) => entry.id === settings.model);
    if (settings.model !== 'inherit' && !selected) throw new Error(`Requested ${role} model is unavailable`);
    if (settings.effort !== 'inherit' && selected?.efforts && !selected.efforts.includes(settings.effort)) {
      throw new Error(`Requested ${role} effort is unsupported`);
    }
    if (settings.contextTier !== 'inherit' && selected?.contextTiers && !selected.contextTiers.includes(settings.contextTier)) {
      throw new Error(`Requested ${role} context tier is unsupported`);
    }
    const request = {
      ...(selected ? { model: selected.id } : {}),
      ...(settings.effort === 'inherit' ? {} : { reasoning_effort: settings.effort }),
      ...(settings.contextTier === 'inherit' ? {} : { context_tier: settings.contextTier }),
    };
    return [role, { selector: settings.model, request,
      selection: family ? 'Latest numeric full-family version in the live catalog; not a measured capability ranking.' :
        selected ? 'Explicit catalog model.' : 'Inherited host selection.',
      capabilityEvidence: selected?.efforts ? 'reported_by_catalog' : 'effort_capability_not_reported_by_catalog',
      execution: 'requested_not_yet_reported' }];
  }));
}
