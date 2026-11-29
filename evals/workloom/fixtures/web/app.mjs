import { renderStatus } from './src/view.mjs';
import { filterItems } from './src/filters.mjs';
import { loadPrefs, savePrefs } from './src/preferences.mjs';
import { createController } from './src/controller.mjs';

const request = await fetch('request.json').then((response) => response.json());
const items = [
  { id: 'a', title: 'Alpha', done: false },
  { id: 'b', title: 'Beta', done: true },
  { id: 'c', title: '<b>Alpha second</b>', done: false },
];
const summary = document.querySelector('#summary');
const list = document.querySelector('#items');
const query = document.querySelector('#query');
const status = document.querySelector('#status');
let controller;
function render(state) {
  summary.innerHTML = renderStatus(state);
  list.replaceChildren(...state.items.map((item) => {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.textContent = `${item.title} (${item.done ? 'done' : 'open'})`;
    button.dataset.id = item.id;
    button.addEventListener('click', () => controller?.toggle(item.id));
    li.append(button);
    return li;
  }));
}
if (request.size === 'small') {
  render({ phase: 'ready', items });
  document.querySelector('#loading').onclick = () => render({ phase: 'loading', items: [] });
  document.querySelector('#empty').onclick = () => render({ phase: 'ready', items: [] });
  document.querySelector('#error').onclick = () =>
    render({ phase: 'error', items: [], message: '<b>network failed</b>' });
} else if (request.size === 'medium') {
  const filters = loadPrefs(localStorage);
  query.value = filters.query;
  status.value = filters.status;
  const update = () => {
    const next = { query: query.value, status: status.value };
    savePrefs(localStorage, next);
    render({ phase: 'ready', items: filterItems(items, next) });
  };
  query.oninput = status.onchange = update;
  update();
} else {
  controller = createController({
    storage: localStorage, render,
    source: async () => {
      const response = await fetch('/api/items');
      if (!response.ok) throw new Error('network failed');
      return response.json();
    },
  });
  window.workspaceController = controller;
  const filters = controller.getState().filters;
  query.value = filters.query;
  status.value = filters.status;
  query.oninput = status.onchange = () =>
    controller.setFilters({ query: query.value, status: status.value });
  document.querySelector('#refresh').onclick = () => controller.reload();
  await controller.reload();
}
