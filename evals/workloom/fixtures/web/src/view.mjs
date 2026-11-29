export function renderStatus(state) {
  const escape = (text) => String(text).replace(/[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const message = state.phase === 'loading' ? 'Loading'
    : state.phase === 'error' ? state.message
      : state.items.length ? 'Ready' : 'No items';
  return `<div role="${state.phase === 'error' ? 'alert' : 'status'}">${escape(message)}</div>`;
}
