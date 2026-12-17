import { $, el, fa, formatBytes, sizeChange, outputName, downloadBlob } from './utils.js';
import { toast, renderFormats } from './ui.js';
import { sniff, setupDropzone, acceptDrops } from './file-manager.js';
import { addHistory, saveSetting, loadSetting } from './database.js';

const FORMATS = [
  { id: 'jpg', label: 'JPG' }, { id: 'png', label: 'PNG' }, { id: 'webp', label: 'WebP' }, { id: 'avif', label: 'AVIF' },
  { id: 'gif', label: 'GIF' }, { id: 'bmp', label: 'BMP' }, { id: 'tiff', label: 'TIFF' }, { id: 'ico', label: 'ICO' },
  { id: 'svg', label: 'SVG', reason: 'تبدیل عکس به وکتور (Vectorize) پیاده‌سازی نشده است.' },
  { id: 'heic', label: 'HEIC', reason: 'رمزگذار HEIC در مرورگر وجود ندارد.' },
];
const LOSSY = new Set(['jpg', 'webp', 'avif']);
const DEFAULT_QUALITY = 85;
const NOTES = {
  gif: 'خروجی GIF یک تصویر ثابت با حداکثر ۲۵۶ رنگ است.',
  ico: 'ICO حداکثر ۲۵۶×۲۵۶ پیکسل است و تصویر بزرگ‌تر کوچک می‌شود.',
  tiff: 'TIFF بدون فشرده‌سازی ذخیره می‌شود و حجم آن زیاد است.',
  bmp: 'BMP فشرده نیست و شفافیت ندارد.',
  jpg: 'JPG شفافیت ندارد؛ بخش‌های شفاف با رنگ پس‌زمینه پر می‌شوند.',
  avif: 'رمزگذاری AVIF برای تصاویر بزرگ ممکن است چند ده ثانیه طول بکشد.',
};
const ERRORS = {
  DECODE: 'خواندن تصویر ممکن نشد؛ فایل خراب است یا مرورگر شما این گونه‌ی فرمت را باز نمی‌کند.',
  TOO_LARGE: 'ابعاد تصویر بیش از حد بزرگ است (حداکثر ۱۰۰ مگاپیکسل).',
  MEMORY: 'حافظه‌ی مرورگر کافی نبود. ابعاد خروجی را کوچک‌تر کنید.',
  UNSUPPORTED: 'مرورگر شما رمزگذار این فرمت را ندارد.',
  ENCODE: 'ساخت فایل خروجی ناموفق بود.',
  CRASH: 'پردازشگر تصویر متوقف شد (احتمالاً کمبود حافظه). دوباره تلاش کنید.',
  CANCELLED: 'لغو شد.',
};
const MAX_FILE = 200 * 1024 * 1024;
const supportsWorker = typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap !== 'undefined';

let worker = null;
let jobId = 0;
const pending = new Map();
const items = [];
let busy = false;
let cancelled = false;
let qualityTouched = false;
let format = 'png';

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('../workers/image-worker.js', import.meta.url));
  worker.onmessage = ({ data }) => {
    const job = pending.get(data.id);
    if (!job) return;
    if (data.progress !== undefined) { job.onProgress?.(data.progress); return; }
    pending.delete(data.id);
    if (data.error) job.reject(new Error(data.error)); else job.resolve(data.result);
  };
  worker.onerror = () => stopWorker('CRASH');
  return worker;
}

function stopWorker(code) {
  worker?.terminate();
  worker = null;
  pending.forEach((job) => job.reject(new Error(code)));
  pending.clear();
}

function callWorker(message, transfer = [], onProgress) {
  return new Promise((resolve, reject) => {
    const id = ++jobId;
    pending.set(id, { resolve, reject, onProgress });
    getWorker().postMessage({ ...message, id }, transfer);
  });
}

/** SVG داخل <img> رسم می‌شود؛ در این حالت اسکریپت و منبع خارجی اجرا نمی‌شود */
async function rasterizeSvg(file, options) {
  const text = await file.text();
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  if (svg.nodeName !== 'svg' || doc.querySelector('parsererror')) throw new Error('DECODE');
  const box = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  const attr = (name) => (/^[\d.]+(px)?$/.test(svg.getAttribute(name) || '') ? parseFloat(svg.getAttribute(name)) : 0);
  let width = attr('width') || box[2] || 1024;
  let height = attr('height') || box[3] || 1024;
  if (!svg.getAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  // اگر خروجی بزرگ‌تر خواسته شده، با همان اندازه رسم می‌شود تا تیز بماند
  if (options?.width || options?.height) {
    const scale = Math.max((options.width || 0) / width, (options.height || 0) / height);
    width *= scale; height *= scale;
  }
  width = Math.round(width); height = Math.round(height);
  if (width * height > 50e6) throw new Error('TOO_LARGE');
  svg.setAttribute('width', width);
  svg.setAttribute('height', height);
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(doc)], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = el('canvas', { width, height });
    canvas.getContext('2d').drawImage(img, 0, 0, width, height);
    return await createImageBitmap(canvas);
  } catch {
    throw new Error('DECODE');
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function decodeHeic(file) {
  const { heicTo } = await import('../vendor/heic/heic-to.min.js'); // فقط هنگام نیاز
  try {
    return await heicTo({ blob: file, type: 'bitmap' });
  } catch {
    throw new Error('DECODE');
  }
}

async function send(type, item, options, onProgress) {
  const job = { type, format: item.format, options };
  if (item.format === 'svg') job.bitmap = await rasterizeSvg(item.file, options);
  else if (item.format === 'heic') job.bitmap = await decodeHeic(item.file);
  else job.file = item.file;
  return callWorker(job, job.bitmap ? [job.bitmap] : [], onProgress);
}

async function isAnimated(file, type) {
  if (!['gif', 'webp', 'png'].includes(type) || file.size > 30e6) return false;
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (type === 'gif') {
    // شمارش بلوک‌های Graphic Control Extension
    let frames = 0;
    for (let i = 0; i < bytes.length - 3 && frames < 2; i++) {
      if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9 && bytes[i + 2] === 4) frames++;
    }
    return frames > 1;
  }
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096));
  return head.includes(type === 'webp' ? 'ANIM' : 'acTL');
}

function revoke(item) {
  URL.revokeObjectURL(item.thumbUrl);
  URL.revokeObjectURL(item.outputUrl);
  item.thumbUrl = item.outputUrl = '';
}

function remove(item) {
  revoke(item);
  items.splice(items.indexOf(item), 1);
  item.node.remove();
  refresh();
}

function renderCard(item) {
  const meta = [item.format.toUpperCase(), formatBytes(item.file.size)];
  if (item.width) meta.push(`${item.width} × ${item.height}`);
  const info = el('div', {},
    el('span', { className: 'file-name' }, item.file.name),
    el('span', { className: 'file-meta' }, meta.join(' • ')),
    el('div', { className: `file-status ${item.statusType || ''}` }, item.status || ''));
  const children = [
    item.thumbUrl ? el('img', { className: 'thumb', src: item.thumbUrl, alt: `پیش‌نمایش ${item.file.name}` }) : el('div', { className: 'thumb' }),
    info,
    el('button', { type: 'button', className: 'btn btn-ghost btn-sm danger', disabled: busy, onclick: () => remove(item) }, 'حذف'),
  ];
  if (item.output) {
    const { blob, width, height, name, format: outFormat } = item.output;
    const previewable = outFormat !== 'tiff'; // مرورگرها TIFF را نمایش نمی‌دهند
    children.push(el('div', { className: 'output' },
      previewable ? el('img', { className: 'thumb', src: item.outputUrl, alt: `خروجی ${name}` }) : el('div', { className: 'thumb' }),
      el('div', {},
        el('span', { className: 'file-name' }, name),
        el('span', { className: 'file-meta' }, `${outFormat.toUpperCase()} • ${width} × ${height} • ${formatBytes(blob.size)}`),
        el('div', { className: 'file-status' }, `${formatBytes(item.file.size)} ← ${formatBytes(blob.size)} (${sizeChange(item.file.size, blob.size)})`
          + (previewable ? '' : ' — پیش‌نمایش TIFF در مرورگر ممکن نیست.'))),
      el('button', { type: 'button', className: 'btn btn-primary btn-sm', onclick: () => downloadBlob(blob, name) }, 'دانلود')));
  }
  const node = el('li', { className: 'file-card' }, ...children);
  if (item.node) item.node.replaceWith(node); else $('#imageList').append(node);
  item.node = node;
}

async function addFiles(files) {
  if (!supportsWorker) { toast('مرورگر شما قدیمی است. آخرین نسخه‌ی Chrome، Edge یا Firefox را استفاده کنید.', 'error'); return; }
  for (const file of files) {
    const { kind, format: type } = await sniff(file);
    if (kind !== 'image') { toast(`«${file.name}» تصویر معتبری نیست.`, 'error'); continue; }
    if (file.size > MAX_FILE) { toast(`«${file.name}» بزرگ‌تر از ۲۰۰ مگابایت است.`, 'error'); continue; }
    const item = { file, format: type, status: 'در حال خواندن…' };
    items.push(item);
    renderCard(item);
    refresh();
    try {
      const info = await send('probe', item);
      if (!items.includes(item)) continue;
      Object.assign(item, { width: info.width, height: info.height, thumbUrl: URL.createObjectURL(info.thumb), status: '' });
      if (await isAnimated(file, type)) {
        item.status = 'تصویر متحرک است؛ فقط فریم اول تبدیل می‌شود. برای حفظ حرکت GIF از بخش ویدیو استفاده کنید.';
        item.statusType = 'warn';
      }
    } catch (error) {
      item.invalid = true;
      item.status = ERRORS[error.message] || ERRORS.DECODE;
      item.statusType = 'error';
    }
    if (items.includes(item)) renderCard(item);
    refresh();
  }
}

function settings() {
  return {
    format,
    quality: Number($('#quality').value),
    width: Math.max(0, parseInt($('#width').value, 10) || 0),
    height: Math.max(0, parseInt($('#height').value, 10) || 0),
    keepRatio: $('#keepRatio').checked,
    background: $('#bgColor').value,
  };
}

/** خروجیِ هم‌فرمت فقط وقتی مجاز است که واقعاً چیزی تغییر کند */
function changesSomething(item, options) {
  if (item.format !== options.format) return true;
  return Boolean(options.width || options.height) || (LOSSY.has(options.format) && qualityTouched);
}

function refresh() {
  const options = settings();
  $('#imageWorkspace').hidden = !items.length;
  $('#imageDrop').hidden = items.length > 0;
  $('#imageCount').textContent = `${fa(items.length)} فایل`;
  $('#qualityField').hidden = !LOSSY.has(format);
  $('#bgField').hidden = !(format === 'jpg' || format === 'bmp');
  $('#qualityOut').textContent = `${fa(options.quality)}٪`;
  $('#imageFormatNote').textContent = NOTES[format] || '';
  const eligible = items.filter((i) => i.width && !i.invalid && changesSomething(i, options));
  const button = $('#imageConvert');
  button.disabled = busy || !eligible.length;
  button.textContent = eligible.length > 1 ? `تبدیل ${fa(eligible.length)} تصویر` : 'تبدیل تصویر';
  if (!busy && !eligible.length && items.some((i) => i.width)) {
    $('#imageFormatNote').textContent = 'فرمت خروجی با ورودی یکی است؛ ابعاد یا کیفیت را تغییر دهید یا فرمت دیگری انتخاب کنید.';
  }
  $('#imageZip').hidden = items.filter((i) => i.output).length < 2;
  $('#imageClear').disabled = $('#imageAddMore').disabled = busy;
}

async function convertAll() {
  if (busy) return;
  const options = settings();
  const queue = items.filter((i) => i.width && !i.invalid && changesSomething(i, options));
  if (!queue.length) return;
  busy = true; cancelled = false;
  const bar = $('#imageProgressBar');
  $('#imageProgress').hidden = false;
  items.forEach(renderCard);
  refresh();
  let done = 0;
  let failed = 0;
  for (const item of queue) {
    if (cancelled) break;
    const index = done + failed;
    bar.value = index / queue.length;
    $('#imageStatus').textContent = `در حال تبدیل ${fa(index + 1)} از ${fa(queue.length)}…`;
    URL.revokeObjectURL(item.outputUrl);
    item.output = null; item.status = 'در حال پردازش…'; item.statusType = '';
    renderCard(item);
    const record = { type: 'image', name: item.file.name, from: item.format, to: options.format, inSize: item.file.size };
    try {
      const result = await send('convert', item, options, (p) => { bar.value = (index + p) / queue.length; });
      item.output = { ...result, format: options.format, name: outputName(item.file.name, options.format) };
      item.outputUrl = URL.createObjectURL(result.blob);
      item.status = 'تبدیل شد ✓';
      done++;
      addHistory({ ...record, outSize: result.blob.size, status: 'success' });
    } catch (error) {
      const stopped = error.message === 'CANCELLED';
      item.status = ERRORS[error.message] || 'خطای پیش‌بینی‌نشده در تبدیل.';
      item.statusType = 'error';
      if (!stopped) failed++;
      addHistory({ ...record, status: stopped ? 'cancelled' : 'error' });
    }
    renderCard(item);
  }
  busy = false;
  $('#imageProgress').hidden = true;
  items.forEach(renderCard);
  refresh();
  if (cancelled) toast('تبدیل لغو شد.');
  else if (failed) toast(`${fa(done)} فایل تبدیل شد و ${fa(failed)} فایل خطا داشت.`, 'error');
  else toast(`${fa(done)} تصویر با موفقیت تبدیل شد.`, 'success');
}

async function downloadZip() {
  const button = $('#imageZip');
  button.disabled = true;
  try {
    const { zipSync } = await import('../vendor/zip/fflate.js');
    const entries = {};
    for (const { output } of items.filter((i) => i.output)) {
      let name = output.name;
      for (let n = 2; entries[name]; n++) name = output.name.replace(/(\.[^.]+)$/, `-${n}$1`);
      entries[name] = new Uint8Array(await output.blob.arrayBuffer());
    }
    // تصاویر خودشان فشرده‌اند، پس بدون فشرده‌سازی مجدد بسته‌بندی می‌شوند
    downloadBlob(new Blob([zipSync(entries, { level: 0 })], { type: 'application/zip' }), 'tabdilyar-images.zip');
  } catch {
    toast('ساخت ZIP ممکن نشد (احتمالاً کمبود حافظه). فایل‌ها را جداگانه دانلود کنید.', 'error');
  } finally {
    button.disabled = false;
  }
}

export async function initImageConverter() {
  renderFormats($('#imageFormats'), 'imageFormat', FORMATS, (id) => {
    format = id;
    saveSetting('imageFormat', id);
    refresh();
  });
  const radio = (id) => $(`input[name="imageFormat"][value="${id}"]`);
  FORMATS.filter((f) => f.reason).forEach((f) => { radio(f.id).disabled = true; });

  setupDropzone($('#imageDrop'), $('#imageInput'), addFiles);
  acceptDrops($('#images'), $('#imageDrop'), addFiles);
  $('#imageAddMore').addEventListener('click', () => $('#imageInput').click());
  $('#imageClear').addEventListener('click', () => {
    items.forEach((i) => { revoke(i); i.node.remove(); });
    items.length = 0;
    refresh();
  });
  $('#imageSettings').addEventListener('submit', (e) => e.preventDefault());
  $('#imageSettings').addEventListener('input', (e) => {
    if (e.target.id === 'quality') { qualityTouched = e.target.valueAsNumber !== DEFAULT_QUALITY; saveSetting('quality', e.target.value); }
    refresh();
  });
  $('#imageConvert').addEventListener('click', convertAll);
  $('#imageCancel').addEventListener('click', () => { cancelled = true; stopWorker('CANCELLED'); });
  $('#imageZip').addEventListener('click', downloadZip);

  const [savedFormat, savedQuality] = await Promise.all([loadSetting('imageFormat'), loadSetting('quality')]);
  if (savedQuality) $('#quality').value = savedQuality;
  if (savedFormat && radio(savedFormat) && !radio(savedFormat).disabled) format = savedFormat;
  radio(format).checked = true;
  refresh();

  // تشخیص توان واقعی مرورگر
  if (supportsWorker) {
    try {
      const { webp } = await callWorker({ type: 'capabilities' });
      if (!webp) {
        radio('webp').disabled = true;
        radio('webp').parentElement.title = 'مرورگر شما رمزگذار WebP ندارد.';
        if (format === 'webp') { format = 'png'; radio('png').checked = true; refresh(); }
      }
    } catch { /* هنگام تبدیل خطا نمایش داده می‌شود */ }
  }
}
