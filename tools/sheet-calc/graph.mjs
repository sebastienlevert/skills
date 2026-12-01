// Dependency graph: precedents, dependents, cycles and recalculation order.
import { compareAddresses, parseAddress } from './parse.mjs';

function collectReferences(node, found) {
  switch (node.type) {
    case 'ref':
      found.refs.push(node.ref);
      break;
    case 'range':
      found.ranges.push([parseAddress(node.from), parseAddress(node.to)]);
      break;
    case 'unary':
    case 'percent':
      collectReferences(node.operand, found);
      break;
    case 'binary':
      collectReferences(node.left, found);
      collectReferences(node.right, found);
      break;
    case 'call':
      for (const arg of node.args) collectReferences(arg, found);
      break;
    default:
      break;
  }
  return found;
}

const inside = (position, [from, to]) =>
  position.row >= from.row && position.row <= to.row && position.col >= from.col && position.col <= to.col;

// formulas maps every defined cell to its formula AST, or null for constants and unparsable formulas.
export function buildGraph(formulas) {
  const addresses = Object.keys(formulas).sort(compareAddresses);
  const defined = new Set(addresses);
  const positions = addresses.map((address) => [address, parseAddress(address)]);
  const precedents = {};
  const dependents = {};
  for (const address of addresses) {
    precedents[address] = [];
    dependents[address] = [];
  }
  for (const address of addresses) {
    const tree = formulas[address];
    if (!tree) continue;
    const { refs, ranges } = collectReferences(tree, { refs: [], ranges: [] });
    const found = new Set(refs.filter((ref) => defined.has(ref)));
    for (const range of ranges) {
      for (const [candidate, position] of positions) if (inside(position, range)) found.add(candidate);
    }
    precedents[address] = [...found].sort(compareAddresses);
    // Visiting cells in row-major order keeps every dependents list sorted.
    for (const precedent of precedents[address]) dependents[precedent].push(address);
  }
  return { precedents, dependents };
}

// Tarjan's strongly connected components, iterative so long chains cannot overflow the stack.
export function findCycles(graph) {
  const addresses = Object.keys(graph.precedents).sort(compareAddresses);
  const index = new Map();
  const low = new Map();
  const stack = [];
  const onStack = new Set();
  const cycles = [];
  let counter = 0;
  for (const root of addresses) {
    if (index.has(root)) continue;
    const work = [[root, 0]];
    while (work.length) {
      const frame = work[work.length - 1];
      const [node, edge] = frame;
      if (edge === 0) {
        index.set(node, counter);
        low.set(node, counter);
        counter += 1;
        stack.push(node);
        onStack.add(node);
      }
      const edges = graph.precedents[node];
      if (edge < edges.length) {
        frame[1] += 1;
        const target = edges[edge];
        if (!index.has(target)) work.push([target, 0]);
        else if (onStack.has(target)) low.set(node, Math.min(low.get(node), index.get(target)));
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1][0];
        low.set(parent, Math.min(low.get(parent), low.get(node)));
      }
      if (low.get(node) !== index.get(node)) continue;
      const members = [];
      let member;
      do {
        member = stack.pop();
        onStack.delete(member);
        members.push(member);
      } while (member !== node);
      if (members.length > 1 || graph.precedents[node].includes(node)) cycles.push(members.sort(compareAddresses));
    }
  }
  return cycles.sort((a, b) => compareAddresses(a[0], b[0]));
}

class AddressHeap {
  constructor() {
    this.items = [];
  }

  get size() {
    return this.items.length;
  }

  push(address) {
    const items = this.items;
    items.push(address);
    for (let child = items.length - 1; child > 0;) {
      const parent = (child - 1) >> 1;
      if (compareAddresses(items[parent], items[child]) <= 0) break;
      [items[parent], items[child]] = [items[child], items[parent]];
      child = parent;
    }
  }

  pop() {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
    if (items.length) {
      items[0] = last;
      for (let parent = 0; ;) {
        const left = parent * 2 + 1;
        const right = left + 1;
        let smallest = parent;
        if (left < items.length && compareAddresses(items[left], items[smallest]) < 0) smallest = left;
        if (right < items.length && compareAddresses(items[right], items[smallest]) < 0) smallest = right;
        if (smallest === parent) break;
        [items[parent], items[smallest]] = [items[smallest], items[parent]];
        parent = smallest;
      }
    }
    return top;
  }
}

// Kahn's algorithm over the cells outside cycles; cycle members count as already settled,
// and the ready cell that comes first in row-major order always goes next.
export function recalcOrder(graph) {
  const members = new Set(findCycles(graph).flat());
  const waiting = new Map();
  const ready = new AddressHeap();
  for (const address of Object.keys(graph.precedents)) {
    if (members.has(address)) continue;
    const count = graph.precedents[address].filter((precedent) => !members.has(precedent)).length;
    waiting.set(address, count);
    if (count === 0) ready.push(address);
  }
  const order = [];
  while (ready.size) {
    const address = ready.pop();
    order.push(address);
    for (const dependent of graph.dependents[address]) {
      if (members.has(dependent)) continue;
      const count = waiting.get(dependent) - 1;
      waiting.set(dependent, count);
      if (count === 0) ready.push(dependent);
    }
  }
  return order;
}

// Every cell whose value can change when address changes, excluding address itself.
export function affected(graph, address) {
  const seen = new Set();
  const queue = [...(graph.dependents[address] ?? [])];
  while (queue.length) {
    const next = queue.shift();
    if (seen.has(next)) continue;
    seen.add(next);
    queue.push(...graph.dependents[next]);
  }
  seen.delete(address);
  return [...seen].sort(compareAddresses);
}
