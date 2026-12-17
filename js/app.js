import { $, $$, el, formatBytes } from './utils.js';
import { initTheme, initNav, toast } from './ui.js';
import { listHistory, deleteHistory, clearHistory, onHistoryChange, saveSetting } from './database.js';
import { initImageConverter } from './image-converter.js';
import { initVideoConverter } from './video-converter.js';

const statusText = { success: 'موفق', error: 'ناموفق', cancelled: 'لغوشده' };
let filter = 'all';

async function renderHistory() {
  const list = $('#historyList');
  let items;
  try {
    items = await listHistory();
  } catch {
    list.replaceChildren(el('li', { className: 'empty' }, 'مرورگر اجازه‌ی ذخیره‌ی محلی نمی‌دهد (مثلاً حالت خصوصی). تبدیل‌ها کار می‌کنند ولی تاریخچه ذخیره نمی‌شود.'));
    return;
  }
  const visible = items.filter((i) => filter === 'all' || i.type === filter);
  $('#historyClear').disabled = !items.length;
  if (!visible.length) {
    list.replaceChildren(el('li', { className: 'empty' }, 'هنوز تبدیلی ثبت نشده است.'));
    return;
  }
  const dateFormat = new Intl.DateTimeFormat('fa-IR', { dateStyle: 'medium', timeStyle: 'short' });
  list.replaceChildren(...visible.map((item) => el('li', {},
    el('div', {},
      el('span', { className: 'file-name' }, item.name),
      el('span', { className: `file-meta ${item.status === 'success' ? '' : 'history-fail'}` },
        `${item.type === 'image' ? 'عکس' : 'ویدیو'} • ${item.from.toUpperCase()} ← ${item.to.toUpperCase()} • `
        + `${formatBytes(item.inSize)}${item.outSize ? ` به ${formatBytes(item.outSize)}` : ''} • `
        + `${statusText[item.status]} • ${dateFormat.format(item.date)}`)),
    el('button', { type: 'button', className: 'btn btn-ghost btn-sm danger', 'aria-label': `حذف ${item.name} از تاریخچه`, onclick: () => deleteHistory(item.id) }, 'حذف'))));
}

function init() {
  $('#year').textContent = new Intl.DateTimeFormat('fa-IR', { year: 'numeric' }).format(new Date());
  initTheme((theme) => saveSetting('theme', theme));
  initNav();

  $$('[data-filter]').forEach((button) => button.addEventListener('click', () => {
    filter = button.dataset.filter;
    $$('[data-filter]').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
    renderHistory();
  }));
  $('#historyClear').addEventListener('click', async () => {
    if (!confirm('کل تاریخچه پاک شود؟')) return;
    await clearHistory();
    toast('تاریخچه پاک شد.', 'success');
  });
  onHistoryChange(renderHistory);
  renderHistory();

  initImageConverter();
  initVideoConverter();

  // رها کردن فایل بیرون از ناحیه‌ها نباید صفحه را عوض کند
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => e.preventDefault());
}

init();
