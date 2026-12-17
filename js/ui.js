import { $, $$, el } from './utils.js';

export function toast(message, type = 'info') {
  const node = el('div', { className: `toast ${type}`, role: type === 'error' ? 'alert' : 'status' }, message);
  $('#toasts').append(node);
  setTimeout(() => node.remove(), type === 'error' ? 7000 : 4000);
}

export function initTheme(onChange) {
  $('#themeToggle').addEventListener('click', () => {
    const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('tabdilyar-theme', theme); } catch { /* حالت خصوصی */ }
    onChange(theme);
  });
}

/** مشخص کردن گزینه‌ی فعال منو بر اساس اسکرول */
export function initNav() {
  const links = $$('[data-nav]');
  const sections = [$('#home'), $('#images'), $('#videos'), $('#history')];
  let queued = false;
  const update = () => {
    queued = false;
    const current = sections.filter((s) => s.getBoundingClientRect().top < window.innerHeight * 0.4).pop();
    links.forEach((a) => {
      const active = a.dataset.nav === current?.id;
      a.classList.toggle('active', active);
      if (active) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current');
    });
  };
  addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(update); } }, { passive: true });
  update();
}

export function renderFormats(container, name, formats, onChange) {
  container.replaceChildren(...formats.map((f) =>
    el('label', { title: f.reason || '' },
      el('input', { type: 'radio', name, value: f.id, onchange: () => onChange(f.id) }),
      el('span', {}, f.label))));
}

export function infoGrid(container, rows) {
  container.replaceChildren(...rows.map(([term, value]) => el('div', {}, el('dt', {}, term), el('dd', {}, value))));
}
