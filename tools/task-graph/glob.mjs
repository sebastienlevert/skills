// Path normalization and glob matching (*, **, ?, {a,b}, !negation) against manifest paths.
import { byName } from './graph.mjs';

export function normalizePath(path) {
  const segments = [];
  for (const segment of String(path).replace(/\\/g, '/').split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..' && segments.length && segments.at(-1) !== '..') segments.pop();
    else segments.push(segment);
  }
  return segments.join('/');
}

export function expandBraces(pattern) {
  let depth = 0;
  let open = -1;
  let close = -1;
  for (let position = 0; position < pattern.length; position += 1) {
    if (pattern[position] === '{') {
      if (depth === 0 && open === -1) open = position;
      depth += 1;
    } else if (pattern[position] === '}') {
      depth -= 1;
      if (depth < 0) break;
      if (depth === 0 && close === -1) close = position;
    }
  }
  if (depth !== 0) throw new Error(`invalid pattern '${pattern}': unbalanced braces`);
  if (open === -1) return [pattern];
  const alternatives = [];
  let start = open + 1;
  let level = 0;
  for (let position = open + 1; position < close; position += 1) {
    const char = pattern[position];
    if (char === '{') level += 1;
    else if (char === '}') level -= 1;
    else if (char === ',' && level === 0) {
      alternatives.push(pattern.slice(start, position));
      start = position + 1;
    }
  }
  alternatives.push(pattern.slice(start, close));
  const prefix = pattern.slice(0, open);
  const suffix = pattern.slice(close + 1);
  return alternatives.flatMap((alternative) => expandBraces(prefix + alternative + suffix));
}

const escape = (char) => char.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

function segmentSource(segment) {
  if (segment === '**') return '(?:/[^/]+)*';
  let source = '/';
  for (const char of segment) source += char === '*' ? '[^/]*' : char === '?' ? '[^/]' : escape(char);
  return source;
}

// Paths are matched as "/a/b" so a "**" segment can absorb zero or more "/segment" groups.
export function createMatcher(pattern) {
  const sources = expandBraces(pattern).map((expansion) => normalizePath(expansion).split('/').filter(Boolean)
    .map(segmentSource).join(''));
  const regex = new RegExp(`^(?:${sources.join('|')})$`, 'u');
  return (path) => {
    const normalized = normalizePath(path);
    return regex.test(normalized ? `/${normalized}` : '');
  };
}

export const matchGlob = (pattern, path) => createMatcher(pattern)(path);

export function expandGlobs(patterns, paths) {
  const include = [];
  const exclude = [];
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) exclude.push(createMatcher(pattern.slice(1)));
    else include.push(createMatcher(pattern));
  }
  return [...new Set(paths.map(normalizePath))]
    .filter((path) => include.some((match) => match(path)) && !exclude.some((match) => match(path)))
    .sort(byName);
}
