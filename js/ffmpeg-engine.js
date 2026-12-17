/** بارگذاری تنبل FFmpeg.wasm (تک‌هسته‌ای) و تشخیص توانایی‌های Core */
import { FFmpeg } from '../vendor/ffmpeg/classes.js';

const CORE_URL = new URL('../vendor/ffmpeg-core/ffmpeg-core.js', import.meta.url).href;
const WASM_URL = new URL('../vendor/ffmpeg-core/ffmpeg-core.wasm', import.meta.url).href;
const WASM_SIZE = 32.5e6; // برای تخمین درصد وقتی سرور اندازه را نفرستد

let ffmpeg = null;
let wasmBlobUrl = '';
let loading = null;
let download = null; // AbortController دانلود موتور
let generation = 0;
let logs = [];
let logListener = null;
export let capabilities = null;

async function fetchWasm(onProgress) {
  if (wasmBlobUrl) return wasmBlobUrl;
  download = new AbortController();
  const response = await fetch(WASM_URL, { signal: download.signal });
  if (!response.ok) throw new Error('ENGINE_LOAD');
  const total = Number(response.headers.get('content-length')) || WASM_SIZE;
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    onProgress?.(Math.min(received / Math.max(total, WASM_SIZE), 0.99));
  }
  wasmBlobUrl = URL.createObjectURL(new Blob(chunks, { type: 'application/wasm' }));
  return wasmBlobUrl;
}

/** اجرای دستور و برگرداندن کد خروج همراه لاگ */
export async function exec(args, onLog) {
  logs = [];
  logListener = onLog;
  try {
    const code = await ffmpeg.exec(args);
    return { code, log: logs.join('\n') };
  } finally {
    logListener = null;
  }
}

async function detect() {
  const encoders = new Set([...(await exec(['-hide_banner', '-encoders'])).log.matchAll(/^\s*[VAS][.A-Z]{5}\s+(\S+)/gm)].map((m) => m[1]));
  const muxers = new Set([...(await exec(['-hide_banner', '-muxers'])).log.matchAll(/^\s*E\s+(\S+)/gm)].flatMap((m) => m[1].split(',')));
  return { encoders, muxers };
}

export const isLoaded = () => Boolean(ffmpeg?.loaded && capabilities);

export function load(onProgress) {
  if (isLoaded()) return Promise.resolve(ffmpeg);
  if (loading) return loading;
  const mine = generation;
  loading = (async () => {
    const wasmURL = await fetchWasm(onProgress);
    if (mine !== generation) throw new Error('CANCELLED');
    ffmpeg = new FFmpeg();
    ffmpeg.on('log', ({ message }) => {
      logs.push(message);
      if (logs.length > 3000) logs.splice(0, 1000);
      logListener?.(message);
    });
    try {
      await ffmpeg.load({ coreURL: CORE_URL, wasmURL });
      capabilities = await detect();
    } catch (error) {
      if (mine !== generation) throw new Error('CANCELLED');
      reset();
      console.error(error);
      throw new Error('ENGINE_LOAD');
    }
    onProgress?.(1);
    return ffmpeg;
  })().finally(() => { if (mine === generation) loading = null; });
  return loading;
}

/** توقف فوری (لغو) و آزاد کردن تمام حافظه‌ی موتور */
export function reset() {
  generation++;
  download?.abort();
  loading = null;
  ffmpeg?.terminate();
  ffmpeg = null;
}

const INPUT_DIR = '/input';

/** فایل بدون کپی در حافظه به موتور وصل می‌شود (WORKERFS) */
export async function mountInput(file, name) {
  await ffmpeg.createDir(INPUT_DIR).catch(() => {});
  const renamed = new File([file], name); // نام امن برای خط فرمان
  await ffmpeg.mount('WORKERFS', { files: [renamed] }, INPUT_DIR);
  return `${INPUT_DIR}/${name}`;
}

export async function unmountInput() {
  await ffmpeg?.unmount(INPUT_DIR).catch(() => {});
}

export const readOutput = (path) => ffmpeg.readFile(path);
export const removeFile = (path) => ffmpeg?.deleteFile(path).catch(() => {});
