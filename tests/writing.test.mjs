import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const guide = readFileSync(join(root, 'WRITING.md'), 'utf8');

test('technical output combines clarity with scoped BCP 14 requirements without changing existing obligations', () => {
  assert.match(guide, /\| Skills, instructions, issues, epics, ADRs, plan comments, specs,[^\n]+\| Technical \|/);
  assert.match(guide, /RFC 2119 and RFC 8174/);
  assert.match(guide, /MUST; REQUIRED; SHALL[^\n]*mandatory requirement/);
  assert.match(guide, /SHOULD; RECOMMENDED[^\n]*exception[^\n]*consequences/);
  assert.match(guide, /MAY; OPTIONAL[^\n]*permitted option, not uncertainty/);
  assert.match(guide, /Only uppercase forms carry[\s\S]*Normative text can still be binding[\s\S]*preserve existing lowercase obligations/);
  assert.match(guide, /not every sentence is a[\s\S]*normative requirement/);
  assert.match(guide, /Do not replace MUST with SHOULD, or capability with permission/);
});

test('papers, research and replies stay conversational while mixed outputs switch profiles', () => {
  assert.match(guide, /\| Replies, progress updates,[^\n]*papers, research briefs and research narratives \| Conversational \|/);
  assert.match(guide, /Select by output type, not by the owning skill or the previous handoff/);
  assert.match(guide, /research brief stays conversational; an issue drafted from that research uses[\s\S]*technical profile/);
  const conversational = guide.slice(guide.indexOf('## Conversational profile'), guide.indexOf('## Check before delivery'));
  assert.match(conversational, /Papers and research MUST remain conversational even on technical subjects/);
  assert.match(conversational, /no fixed sentence-length gate/);
  assert.match(conversational, /Separate evidence, interpretation[\s\S]*Retain contrary evidence, source dates and meaningful limits/);
  assert.match(conversational, /surrounding paper or research narrative still uses the conversational profile/);
});

test('style never rewrites source data, grants authority or claims dictionary compliance from a test pass', () => {
  assert.match(guide, /style edit MUST NOT change facts,[\s\S]*quotations, requirement IDs or logical conditions/);
  assert.match(guide, /Preserve requirement force, status, uncertainty, privacy and action authority/);
  assert.match(guide, /Do not rewrite[\s\S]*code, quotations or structured payloads/);
  assert.match(guide, /not a complete STE implementation or certification/);
  assert.match(guide, /Do not copy the standard or its dictionary/);
  assert.match(guide, /Do not create a writing-policy file in a user's[\s\S]*repository or start initialization/);
  assert.match(guide, /passing contract test does not establish that approval/);
});

test('every bundled owner and initializer uses one guide without selecting a profile solely by skill', () => {
  const owners = readdirSync(join(root, 'skills'), { withFileTypes: true }).filter((entry) => entry.isDirectory());
  for (const { name } of owners) {
    const file = join(root, 'skills', name, 'SKILL.md');
    const text = readFileSync(file, 'utf8');
    assert.ok(text.includes('[Workloom writing guide](../../WRITING.md)'), name);
    assert.match(text, /Select the profile for each output, not the skill/, name);
    assert.match(text, /conversational for replies, papers and research/, name);
    assert.match(text, /Reuse the guide when unchanged/, name);
  }
  for (const file of ['AGENTS.md', 'AGENTS.repo.md']) {
    const text = readFileSync(join(root, 'skills', 'init', 'assets', file), 'utf8');
    assert.match(text, /bundled WRITING\.md/, file);
    assert.match(text, /papers and\s+research[\s\S]*conversational/, file);
    assert.match(text, /not create a policy file/, file);
  }
});
