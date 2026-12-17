import { $, $$, fa, formatBytes, formatDuration, parseTime, sizeChange, outputName } from './utils.js';
import { toast, renderFormats, infoGrid } from './ui.js';
import { sniff, setupDropzone, acceptDrops } from './file-manager.js';
import { addHistory } from './database.js';
import * as engine from './ffmpeg-engine.js';
import { VIDEO_CODECS, CONTAINERS, UNSTABLE, MIME_TYPES, buildArgs } from './video-formats.js';

const HARD_LIMIT = 2 * 1024 ** 3;
const ERRORS = {
  ENGINE_LOAD: 'موتور تبدیل بارگذاری نشد. اتصال اینترنت را بررسی کنید و صفحه را از طریق وب‌سرور (نه باز کردن مستقیم فایل) اجرا کنید.',
  MEMORY: 'حافظه‌ی مرورگر کم آمد (مشکل از حجم فایل یا محدودیت مرورگر). رزولوشن را کم کنید، بازه‌ی کوتاه‌تری برش بزنید یا حالت «کپی» را امتحان کنید.',
  INVALID: 'فایل ورودی خوانده نشد؛ احتمالاً خراب است یا فرمت آن پشتیبانی نمی‌شود.',
  NO_VIDEO: 'در این فایل جریان تصویر پیدا نشد.',
  CODEC: 'Codec این فایل با تنظیمات انتخابی سازگار نیست. Codec دیگری انتخاب کنید یا «کپی» را غیرفعال کنید.',
  AV1: 'Codec تصویر این فایل AV1 است و موتور فعلی نمی‌تواند آن را رمزگشایی کند. فقط «کپی بدون فشرده‌سازی» به MKV ممکن است.',
  EMPTY: 'خروجی خالی شد. بازه‌ی برش را بررسی کنید.',
  FAILED: 'موتور تبدیل متوقف شد. ممکن است فایل آسیب دیده باشد یا حافظه کافی نباشد. دوباره تلاش کنید.',
};

let current = null; // { file, format, url, duration, width, height, probe }
let container = 'mp4';
let busy = false;
let cancelled = false;
let outputUrl = '';

/* ---------- تنظیمات ---------- */

const supported = (c) => {
  const caps = engine.capabilities;
  if (!caps) return true; // پیش از بارگذاری موتور، فهرست Core همراه پروژه فرض می‌شود
  return caps.muxers.has(c.muxer) && (c.id === 'gif'
    ? caps.encoders.has('gif')
    : caps.encoders.has(c.audio) && c.video.some((v) => v !== 'copy' && caps.encoders.has(VIDEO_CODECS[v].encoder)));
};

function codecAllowed(id, target) {
  if (id === 'copy') return !current?.probe || target.copyVideo.includes(current.probe.vcodec);
  return !engine.capabilities || engine.capabilities.encoders.has(VIDEO_CODECS[id].encoder);
}

function refresh() {
  CONTAINERS.forEach((c) => {
    const input = $(`input[name="videoFormat"][value="${c.id}"]`);
    input.disabled = busy || !supported(c);
    input.parentElement.title = supported(c) ? '' : 'Core فعلی امکان ساخت این قالب را ندارد.';
  });
  const target = CONTAINERS.find((c) => c.id === container);
  const gif = container === 'gif';
  $$('[data-for="gif"]').forEach((n) => { n.hidden = !gif; });
  $$('[data-for="video"]').forEach((n) => { n.hidden = gif; });

  const vcodec = $('#vcodec');
  [...vcodec.options].forEach((o) => { o.disabled = o.value === 'unavailable' || !codecAllowed(o.value, target); });
  if (vcodec.selectedOptions[0]?.disabled) vcodec.value = [...vcodec.options].find((o) => !o.disabled)?.value ?? '';

  const copy = vcodec.value === 'copy';
  const audio = $('#audioMode');
  const probe = current?.probe;
  const copyAudio = audio.querySelector('[value="copy"]');
  copyAudio.disabled = probe ? !target.copyAudio.includes(probe.acodec) : !target.copyAudio.length;
  if (copyAudio.disabled && audio.value === 'copy') audio.value = 'encode';
  audio.disabled = Boolean(probe && !probe.acodec);

  ['resolution', 'fps', 'rateMode', 'qualityPreset', 'crf', 'bitrate'].forEach((id) => { $(`#${id}`).disabled = copy; });
  const mode = $('#rateMode').value;
  $('#presetField').hidden = gif || mode !== 'preset';
  $('#crfField').hidden = gif || mode !== 'crf';
  $('#bitrateField').hidden = gif || mode !== 'bitrate';
  const range = VIDEO_CODECS[vcodec.value]?.crf;
  if (range) {
    const crf = $('#crf');
    crf.min = range.min; crf.max = range.max;
    $('#crfLabel').textContent = `${VIDEO_CODECS[vcodec.value].q ? 'Q' : 'CRF'} (${range.min} تا ${range.max}، کمتر = بهتر)`;
    if (crf.value === '' || +crf.value < range.min || +crf.value > range.max) crf.value = range.medium;
  }

  $('#videoFormatNote').textContent = gif
    ? 'GIF صدا ندارد و حجمش سریع زیاد می‌شود؛ برای آن بازه‌ای کوتاه (چند ثانیه) برش بزنید.'
    : copy ? 'در حالت کپی، کیفیت و ابعاد تغییر نمی‌کند و برش روی نزدیک‌ترین فریم کلیدی انجام می‌شود.'
      : '';
  $('#videoConvert').disabled = busy || !current || !vcodec.value && !gif;
  ['videoRemove', 'videoReplace', 'videoAnalyze'].forEach((id) => { $(`#${id}`).disabled = busy; });
  $('#videoAnalyze').hidden = Boolean(current?.probe);
  $$('#videoSettings input:not([name="videoFormat"]), #videoSettings select, #markStart, #markEnd').forEach((n) => {
    if (busy) n.disabled = true;
    else if (['trimStart', 'trimEnd', 'gifFps', 'gifWidth', 'vcodec', 'markStart', 'markEnd'].includes(n.id)) n.disabled = false;
  });
}

function fillCodecs() {
  const target = CONTAINERS.find((c) => c.id === container);
  $('#vcodec').replaceChildren(...target.video.map((id) => new Option(VIDEO_CODECS[id].label, id)),
    ...(UNSTABLE[container] || []).map((label) => new Option(`${label} (در این نسخه ناپایدار)`, 'unavailable')));
  $('#crf').value = '';
  refresh();
}

/* ---------- فایل ---------- */

function memoryWarning(file) {
  const mb = file.size / 1024 ** 2;
  const lowDevice = (navigator.deviceMemory && navigator.deviceMemory <= 4) || /Android|iPhone|iPad/i.test(navigator.userAgent);
  if (mb > 1000) return 'این فایل بسیار حجیم است و احتمال شکست تبدیل به‌دلیل کمبود حافظه زیاد است. برش کوتاه یا حالت «کپی» را امتحان کنید.';
  if (mb > (lowDevice ? 150 : 400)) return 'فایل نسبتاً حجیم است. تبدیل ممکن است طولانی شود؛ تب‌های دیگر را ببندید و این صفحه را باز نگه دارید.';
  return '';
}

function showInfo() {
  const { file, format, duration, width, height, probe } = current;
  const rows = [
    ['نام فایل', file.name], ['فرمت', format.toUpperCase()], ['حجم', formatBytes(file.size)],
    ['مدت', formatDuration(duration)], ['رزولوشن', width ? `${width} × ${height}` : '—'],
  ];
  if (probe) rows.push(['Codec تصویر', probe.vcodec], ['Codec صدا', probe.acodec || 'بدون صدا']);
  infoGrid($('#videoInfo'), rows);
}

function clearOutput() {
  $('#videoResult').hidden = true;
  $('#outputVideo').removeAttribute('src');
  $('#outputVideo').load();
  $('#outputGif').removeAttribute('src');
  $('#videoDownload').removeAttribute('href');
  URL.revokeObjectURL(outputUrl);
  outputUrl = '';
}

function removeVideo() {
  clearOutput();
  const player = $('#videoPreview');
  player.removeAttribute('src');
  player.load();
  $('#gifPreview').removeAttribute('src');
  if (current) URL.revokeObjectURL(current.url);
  current = null;
  $('#videoWorkspace').hidden = true;
  $('#videoDrop').hidden = false;
  $('#videoError').hidden = true;
  $('#trimStart').value = $('#trimEnd').value = '';
}

async function setVideo(files) {
  if (busy) { toast('تا پایان تبدیل فعلی صبر کنید یا آن را لغو کنید.', 'error'); return; }
  const file = files[0];
  if (files.length > 1) toast('ویدیوها یکی‌یکی تبدیل می‌شوند؛ اولین فایل انتخاب شد.');
  const { kind, format } = await sniff(file);
  if (kind !== 'video' && format !== 'gif') { toast(`«${file.name}» ویدیوی معتبری نیست.`, 'error'); return; }
  if (file.size > HARD_LIMIT) { toast('فایل‌های بزرگ‌تر از ۲ گیگابایت در مرورگر قابل پردازش نیستند.', 'error'); return; }

  removeVideo();
  current = { file, format, url: URL.createObjectURL(file), duration: NaN, width: 0, height: 0, probe: null };
  $('#videoDrop').hidden = true;
  $('#videoWorkspace').hidden = false;
  const warning = memoryWarning(file);
  $('#videoMemory').hidden = !warning;
  $('#videoMemory').textContent = warning;

  const player = $('#videoPreview');
  const gifImage = $('#gifPreview');
  const isGif = format === 'gif';
  player.hidden = isGif;
  gifImage.hidden = !isGif;
  $('#noPreview').hidden = true;
  if (isGif) {
    gifImage.onload = () => { Object.assign(current, { width: gifImage.naturalWidth, height: gifImage.naturalHeight }); showInfo(); };
    gifImage.src = current.url;
  } else {
    player.src = current.url;
  }
  showInfo();
  refresh();
}

/** خواندن مشخصات واقعی جریان‌ها از خروجی «ffmpeg -i» */
async function probeInput(path) {
  const { log } = await engine.exec(['-hide_banner', '-i', path]);
  const video = log.match(/Stream #0.*?: Video: (\w+).*?, (\d{2,5})x(\d{2,5})/);
  if (!/Input #0/.test(log)) throw new Error('INVALID');
  if (!video) throw new Error('NO_VIDEO');
  const time = log.match(/Duration: (\d+):(\d+):([\d.]+)/);
  current.probe = { vcodec: video[1], acodec: log.match(/Stream #0.*?: Audio: (\w+)/)?.[1] || '' };
  current.width ||= Number(video[2]);
  current.height ||= Number(video[3]);
  if (time && !Number.isFinite(current.duration)) current.duration = +time[1] * 3600 + +time[2] * 60 + +time[3];
  showInfo();
}

/* ---------- تبدیل ---------- */

function setStatus(text, value) {
  $('#videoStatus').textContent = text;
  const bar = $('#videoProgressBar');
  if (value === undefined) bar.removeAttribute('value'); else bar.value = value;
}

const loadEngine = () => engine.load((p) => setStatus(
  p < 1 ? `در حال دریافت موتور تبدیل… ${fa(Math.round(p * 100))}٪ (فقط بار اول طولانی است)` : 'موتور آماده شد.', p < 0.99 ? p : undefined));

function setBusy(value) {
  busy = value;
  $('#videoProgress').hidden = !value;
  refresh();
}

function showError(code) {
  const box = $('#videoError');
  box.hidden = false;
  box.textContent = ERRORS[code] || ERRORS.FAILED;
  toast(box.textContent, 'error');
}

const errorCode = (error) => {
  const text = String(error?.message || error);
  if (ERRORS[text] || text === 'CANCELLED') return text;
  return /memory|out of bounds|OOM|allocation|Array buffer|could not be read/i.test(text) ? 'MEMORY' : 'FAILED';
};

async function analyze() {
  if (busy || !current) return;
  cancelled = false;
  $('#videoError').hidden = true;
  setBusy(true);
  try {
    await loadEngine();
    setStatus('در حال بررسی فایل…');
    await probeInput(await engine.mountInput(current.file, 'source'));
    await engine.unmountInput();
  } catch (error) {
    engine.reset();
    if (!cancelled) showError(errorCode(error));
  } finally {
    setBusy(false);
  }
}

function readOptions() {
  const start = parseTime($('#trimStart').value);
  const end = parseTime($('#trimEnd').value);
  const clamp = (id, min, max, fallback) => {
    const n = Number($(id).value);
    return $(id).value !== '' && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
  };
  const vcodec = $('#vcodec').value;
  const range = VIDEO_CODECS[vcodec]?.crf;
  return {
    container, vcodec, start, end,
    resolution: Number($('#resolution').value),
    fps: Number($('#fps').value),
    rateMode: $('#rateMode').value,
    preset: $('#qualityPreset').value,
    crf: range ? clamp('#crf', range.min, range.max, range.medium) : 0,
    bitrate: clamp('#bitrate', 100, 50000, 2000),
    audioMode: $('#audioMode').value,
    gifFps: Number($('#gifFps').value),
    gifWidth: clamp('#gifWidth', 64, 1280, 480),
  };
}

function validate(o) {
  if (Number.isNaN(o.start) || Number.isNaN(o.end)) return 'زمان برش را به شکل ثانیه (مثلاً 12.5) یا 00:01:30 وارد کنید.';
  if (o.end !== null && o.end <= (o.start || 0)) return 'زمان پایان باید بعد از زمان شروع باشد.';
  if (o.start && o.start >= current.duration) return 'زمان شروع از مدت ویدیو بیشتر است.';
  const unchanged = o.container === current.format && !o.start && o.end === null
    && (o.container === 'gif' ? false : o.vcodec === 'copy' && o.audioMode !== 'remove');
  if (unchanged) return 'خروجی دقیقاً همان فایل ورودی می‌شود. فرمت یا یکی از تنظیمات را تغییر دهید.';
  return '';
}

async function convert() {
  if (busy || !current) return;
  const options = readOptions();
  const problem = validate(options);
  if (problem) { toast(problem, 'error'); return; }

  cancelled = false;
  clearOutput();
  $('#videoError').hidden = true;
  setBusy(true);
  const started = performance.now();
  const { file, format } = current;
  const record = { type: 'video', name: file.name, from: format, to: options.container, inSize: file.size };
  const outputPath = `output.${options.container}`;
  try {
    await loadEngine();
    setStatus('در حال آماده‌سازی…');
    const inputPath = await engine.mountInput(file, 'source');
    await probeInput(inputPath);
    refresh(); // ممکن است Codec ناسازگار غیرفعال شده باشد
    const final = readOptions();
    if ((options.vcodec === 'copy' && final.vcodec !== 'copy') || (options.audioMode === 'copy' && final.audioMode !== 'copy')) throw new Error('CODEC');

    if (current.probe.vcodec === 'av1' && final.vcodec !== 'copy') throw new Error('AV1');
    if (format === 'gif' && Number.isFinite(current.duration)) final.gifDuration = current.duration;

    const end = Math.min(final.end ?? Infinity, current.duration || Infinity);
    const total = end - (final.start || 0);
    setStatus('در حال تبدیل…', Number.isFinite(total) ? 0 : undefined);
    const { code, log } = await engine.exec(buildArgs(final, inputPath, outputPath), (line) => {
      const match = line.match(/time=\s*(\d+):(\d+):([\d.]+)/);
      if (!match || !Number.isFinite(total) || total <= 0) return;
      const done = Math.min((+match[1] * 3600 + +match[2] * 60 + +match[3]) / total, 0.99);
      setStatus(`در حال تبدیل… ${fa(Math.round(done * 100))}٪`, done);
    });
    if (code !== 0) {
      console.warn(log);
      if (/out of memory|Cannot allocate|memory access/i.test(log)) throw new Error('MEMORY');
      throw new Error(/Could not (write header|find tag)|not (currently )?supported|Error (while opening|initializing)/i.test(log) ? 'CODEC' : 'FAILED');
    }
    setStatus('در حال تولید فایل خروجی…');
    const data = await engine.readOutput(outputPath);
    if (data.length < 100) throw new Error('EMPTY');
    const blob = new Blob([data], { type: MIME_TYPES[final.container] });
    await engine.removeFile(outputPath);
    await engine.unmountInput();

    showResult(blob, outputName(file.name, final.container), final.container, (performance.now() - started) / 1000);
    addHistory({ ...record, outSize: blob.size, status: 'success' });
    toast('تبدیل با موفقیت انجام شد.', 'success');
  } catch (error) {
    const code = cancelled ? 'CANCELLED' : errorCode(error);
    // موتور از نو ساخته می‌شود تا حافظه آزاد و تلاش دوباره ممکن شود
    engine.reset();
    addHistory({ ...record, status: cancelled ? 'cancelled' : 'error' });
    if (code === 'CANCELLED') toast('پردازش لغو شد.'); else showError(code);
  } finally {
    setBusy(false);
  }
}

function showResult(blob, name, ext, seconds) {
  outputUrl = URL.createObjectURL(blob);
  const player = $('#outputVideo');
  const gif = $('#outputGif');
  const note = $('#outputNoPreview');
  const isGif = ext === 'gif';
  note.hidden = true;
  gif.hidden = !isGif;
  player.hidden = isGif;
  if (isGif) gif.src = outputUrl;
  else {
    player.onerror = () => { player.hidden = true; note.hidden = false; };
    player.src = outputUrl;
  }
  const link = $('#videoDownload');
  link.href = outputUrl;
  link.download = name;
  infoGrid($('#outputInfo'), [
    ['نام فایل', name], ['فرمت', ext.toUpperCase()],
    ['حجم قبل', formatBytes(current.file.size)], ['حجم بعد', formatBytes(blob.size)],
    ['تغییر', sizeChange(current.file.size, blob.size)], ['زمان پردازش', formatDuration(seconds)],
  ]);
  $('#videoResult').hidden = false;
  $('#videoResult').scrollIntoView({ block: 'nearest' });
}

export function initVideoConverter() {
  renderFormats($('#videoFormats'), 'videoFormat', CONTAINERS, (id) => { container = id; fillCodecs(); });
  $(`input[name="videoFormat"][value="${container}"]`).checked = true;
  fillCodecs();

  setupDropzone($('#videoDrop'), $('#videoInput'), setVideo);
  acceptDrops($('#videos'), $('#videoDrop'), setVideo);
  $('#videoReplace').addEventListener('click', () => $('#videoInput').click());
  $('#videoRemove').addEventListener('click', removeVideo);
  $('#videoRestart').addEventListener('click', () => { removeVideo(); $('#videos').scrollIntoView(); });
  $('#videoAgain').addEventListener('click', () => { clearOutput(); $('#videoSettings').scrollIntoView(); });
  $('#videoAnalyze').addEventListener('click', analyze);
  $('#videoConvert').addEventListener('click', convert);
  $('#videoCancel').addEventListener('click', () => { cancelled = true; engine.reset(); });
  $('#videoSettings').addEventListener('submit', (e) => e.preventDefault());
  $('#videoSettings').addEventListener('change', (e) => { if (e.target.name !== 'videoFormat') refresh(); });

  const player = $('#videoPreview');
  player.addEventListener('loadedmetadata', () => {
    if (!current) return;
    current.duration = player.duration;
    current.width = player.videoWidth;
    current.height = player.videoHeight;
    if (!player.videoWidth) { player.hidden = true; $('#noPreview').hidden = false; }
    showInfo();
  });
  player.addEventListener('error', () => {
    if (!current || !player.getAttribute('src')) return;
    player.hidden = true;
    $('#noPreview').hidden = false;
  });
  const mark = (id) => () => {
    if (player.hidden || !player.getAttribute('src')) { toast('پیش‌نمایش در دسترس نیست؛ زمان را دستی وارد کنید.'); return; }
    $(id).value = player.currentTime.toFixed(1);
  };
  $('#markStart').addEventListener('click', mark('#trimStart'));
  $('#markEnd').addEventListener('click', mark('#trimEnd'));

  addEventListener('beforeunload', (e) => { if (busy) e.preventDefault(); });
  if (location.protocol === 'file:') {
    const notice = $('#fileProtocolNotice');
    notice.hidden = false;
    notice.textContent = 'صفحه مستقیم از فایل باز شده است. طبق README آن را با یک وب‌سرور محلی اجرا کنید.';
  }
}
