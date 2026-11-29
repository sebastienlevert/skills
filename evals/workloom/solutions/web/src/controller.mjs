import { filterItems } from './filters.mjs';
import { loadPrefs, savePrefs } from './preferences.mjs';

export function createController({ source, storage, render }) {
  let state = { phase: 'ready', items: [], message: '', filters: loadPrefs(storage) };
  let request = 0;
  const getState = () => structuredClone(state);
  const draw = () => render({ ...getState(), items: filterItems(state.items, state.filters) });
  return {
    getState,
    async reload() {
      const current = ++request;
      state = { ...state, phase: 'loading', message: '' };
      draw();
      try {
        const items = await source();
        if (!Array.isArray(items)) throw new Error('Invalid source');
        if (current === request) {
          state = { ...state, phase: 'ready', items: structuredClone(items), message: '' };
          draw();
        }
      } catch (error) {
        if (current === request) {
          state = { ...state, phase: 'error', message: error.message };
          draw();
        }
      }
      return getState();
    },
    setFilters(filters) {
      savePrefs(storage, filters);
      state = { ...state, filters: { ...filters } };
      draw();
    },
    toggle(id) {
      if (!state.items.some((item) => item.id === id)) throw new Error('Unknown item');
      state = { ...state, items: state.items.map((item) =>
        item.id === id ? { ...item, done: !item.done } : item) };
      draw();
    },
  };
}
