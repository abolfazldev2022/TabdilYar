export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/** ساخت امن عنصر؛ متن‌ها همیشه با textContent درج می‌شوند (جلوگیری از XSS) */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

const faNumber = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 1 });
export const fa = (n) => faNumber.format(n);

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${fa(bytes)} بایت`;
  if (bytes < 1024 ** 2) return `${fa(bytes / 1024)} کیلوبایت`;
  if (bytes < 1024 ** 3) return `${fa(bytes / 1024 ** 2)} مگابایت`;
  return `${fa(bytes / 1024 ** 3)} گیگابایت`;
}

export function sizeChange(before, after) {
  if (!before) return '';
  const percent = ((after - before) / before) * 100;
  if (Math.abs(percent) < 0.05) return 'بدون تغییر حجم';
  return `${fa(Math.abs(percent))}٪ ${percent < 0 ? 'کاهش' : 'افزایش'} حجم`;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return '—';
  const s = Math.round(seconds);
  const parts = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
  if (!parts[0]) parts.shift();
  return parts.map((p) => String(p).padStart(2, '0')).join(':');
}

/** "90" یا "1:30" یا "00:01:30.5" (ارقام فارسی هم پذیرفته می‌شوند) */
export function parseTime(text) {
  const clean = String(text).trim()
    .replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
    .replace('٫', '.');
  if (!clean) return null;
  if (!/^(\d+:){0,2}\d+(\.\d+)?$/.test(clean)) return NaN;
  return clean.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

export function outputName(name, ext) {
  const base = name.replace(/\.[^.]*$/, '').replace(/[\\/:*?"<>|\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, '_').slice(0, 120);
  return `${base || 'file'}.${ext}`;
}

export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  el('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
