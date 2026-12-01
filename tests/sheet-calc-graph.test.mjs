import assert from 'node:assert/strict';
import test from 'node:test';
import { affected, buildGraph, findCycles, recalcOrder } from '../tools/sheet-calc/graph.mjs';

// Syntax trees are built by hand (see the README's syntax tree table) so the graph is tested on its own.
const num = (value) => ({ type: 'number', value });
const ref = (address) => ({ type: 'ref', ref: address });
const range = (from, to) => ({ type: 'range', from, to });
const bin = (op, left, right) => ({ type: 'binary', op, left, right });
const call = (name, ...args) => ({ type: 'call', name, args });

// A1 constant, B1 =C1, C1 =A1+1, A2 =B1, C2 constant
const chain = () => buildGraph({ A1: null, B1: ref('C1'), C1: bin('+', ref('A1'), num(1)), A2: ref('B1'), C2: null });

test('precedents count defined cells only, through references and ranges, sorted row-major', () => {
  const graph = buildGraph({
    A1: null, A2: null, A3: null,
    B1: call('SUM', range('A1', 'A5')), // A4 and A5 are not defined
    B2: bin('+', ref('A1'), ref('C9')), // C9 is not defined
    C1: bin('*', ref('B1'), { type: 'unary', op: '-', operand: ref('B1') }),
    C2: call('IF', ref('A3'), ref('B2'), range('B1', 'B2')),
  });
  assert.deepEqual(graph.precedents, {
    A1: [], A2: [], A3: [], B1: ['A1', 'A2', 'A3'], B2: ['A1'], C1: ['B1'], C2: ['B1', 'B2', 'A3'],
  });
  assert.deepEqual(graph.dependents, {
    A1: ['B1', 'B2'], A2: ['B1'], A3: ['B1', 'C2'], B1: ['C1', 'C2'], B2: ['C2'], C1: [], C2: [],
  });
});

test('references are static: untaken IF branches, self references; names and #REF! add nothing', () => {
  const graph = buildGraph({
    A1: call('IF', { type: 'boolean', value: false }, ref('A1'), num(1)),
    B1: { type: 'error', error: '#REF!' },
    B2: { type: 'percent', operand: { type: 'name', name: 'FOO' } },
  });
  assert.deepEqual(graph.precedents, { A1: ['A1'], B1: [], B2: [] });
  assert.deepEqual(graph.dependents, { A1: ['A1'], B1: [], B2: [] });
  assert.deepEqual(findCycles(graph), [['A1']]);
  assert.deepEqual(recalcOrder(graph), ['B1', 'B2']);
  const empty = buildGraph({});
  assert.deepEqual(empty, { precedents: {}, dependents: {} });
  assert.deepEqual(findCycles(empty), []);
  assert.deepEqual(recalcOrder(empty), []);
});

test('recalculation order is topological with row-major tie-breaking', () => {
  // Ready: A1, C2 -> take A1, which readies C1. Ready: C1 (row 1), C2 (row 2) -> C1, which readies B1.
  // Ready: B1, C2 -> B1, which readies A2. Ready: A2 (col A), C2 (col C) -> A2, then C2.
  assert.deepEqual(recalcOrder(chain()), ['A1', 'C1', 'B1', 'A2', 'C2']);
});

test('cycles are strongly connected components; their dependents still get an order', () => {
  const graph = buildGraph({
    A1: ref('B1'), B1: ref('A1'), // two-cell cycle
    C1: ref('C1'), // self cycle
    D1: ref('E1'), E1: bin('+', ref('D1'), ref('D2')), D2: ref('E1'), // D1 <-> E1 <-> D2
    A2: bin('+', ref('A1'), num(1)), B2: ref('A2'), // dependents of the first cycle
    C3: ref('C2'), // C2 is undefined
  });
  assert.deepEqual(findCycles(graph), [['A1', 'B1'], ['C1'], ['D1', 'E1', 'D2']]);
  assert.deepEqual(recalcOrder(graph), ['A2', 'B2', 'C3']);
  // B1 depends on A1, A2 on A1 and B2 on A2; A1 itself is excluded.
  assert.deepEqual(affected(graph, 'A1'), ['B1', 'A2', 'B2']);
  // The A5/B5 cycle depends on the C6/D6 cycle; the list is still sorted by first member.
  const nested = buildGraph({ A5: bin('+', ref('B5'), ref('C6')), B5: ref('A5'), C6: ref('D6'), D6: ref('C6') });
  assert.deepEqual(findCycles(nested), [['A5', 'B5'], ['C6', 'D6']]);
});

test('affected lists transitive dependents in row-major order', () => {
  const graph = chain();
  assert.deepEqual(affected(graph, 'A1'), ['B1', 'C1', 'A2']); // C1, then B1, then A2
  assert.deepEqual(affected(graph, 'B1'), ['A2']);
  assert.deepEqual(affected(graph, 'A2'), []);
  assert.deepEqual(affected(graph, 'C2'), []);
});
