/* Worker کلاسیک: رمزگشایی، تغییر اندازه و رمزگذاری تصویر خارج از رشته‌ی اصلی */
'use strict';

const MAX_PIXELS = 100e6;
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', avif: 'image/avif' };

let avifModule = null;
let gifModule = null;

function loadTiff() {
  if (!self.UTIF) importScripts('../vendor/tiff/pako_inflate.min.js', '../vendor/tiff/UTIF.js');
  return self.UTIF;
}

function checkSize(width, height) {
  if (!width || !height) throw new Error('DECODE');
  if (width * height > MAX_PIXELS) throw new Error('TOO_LARGE');
}

async function decode(job) {
  if (job.bitmap) return job.bitmap; // SVG و HEIC در رشته‌ی اصلی رمزگشایی می‌شوند
  if (job.format === 'tiff') {
    const UTIF = loadTiff();
    const buffer = await job.file.arrayBuffer();
    const ifd = UTIF.decode(buffer)[0];
    if (!ifd) throw new Error('DECODE');
    checkSize(ifd.t256 && ifd.t256[0], ifd.t257 && ifd.t257[0]);
    UTIF.decodeImage(buffer, ifd);
    const rgba = UTIF.toRGBA8(ifd);
    return createImageBitmap(new ImageData(new Uint8ClampedArray(rgba.buffer), ifd.width, ifd.height));
  }
  try {
    return await createImageBitmap(job.file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('DECODE');
  }
}

/** اندازه‌ی خروجی؛ با حفظ نسبت، تصویر داخل کادر خواسته‌شده جا می‌شود */
function targetSize(source, { width, height, keepRatio, format }) {
  let w = width || 0;
  let h = height || 0;
  if (!w && !h) { w = source.width; h = source.height; }
  else if (keepRatio) {
    const scale = Math.min(w ? w / source.width : Infinity, h ? h / source.height : Infinity);
    w = source.width * scale; h = source.height * scale;
  } else { w = w || source.width; h = h || source.height; }
  if (format === 'ico' && Math.max(w, h) > 256) {
    const scale = 256 / Math.max(w, h);
    w *= scale; h *= scale;
  }
  return { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) };
}

function draw(source, size, background) {
  const canvas = new OffscreenCanvas(size.width, size.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('MEMORY');
  ctx.imageSmoothingQuality = 'high';
  if (background) { ctx.fillStyle = background; ctx.fillRect(0, 0, size.width, size.height); }
  ctx.drawImage(source, 0, 0, size.width, size.height);
  return { canvas, ctx };
}

async function nativeEncode(canvas, format, quality) {
  const blob = await canvas.convertToBlob({ type: MIME[format], quality: quality / 100 });
  // مرورگرِ بدون رمزگذار، بی‌صدا PNG برمی‌گرداند
  return blob.type === MIME[format] ? blob : null;
}

async function encodeAvif(image, quality) {
  if (!avifModule) {
    const factory = (await import('../vendor/avif/avif_enc.js')).default;
    avifModule = await factory({ noInitialRun: true });
  }
  const output = avifModule.encode(new Uint8Array(image.data.buffer), image.width, image.height, {
    quality, qualityAlpha: -1, denoiseLevel: 0, tileColsLog2: 0, tileRowsLog2: 0, speed: 8,
    subsample: 1, chromaDeltaQ: false, sharpness: 0, tune: 0, enableSharpYUV: false, bitDepth: 8, lossless: false,
  });
  if (!output) throw new Error('ENCODE');
  return new Blob([output.slice()], { type: 'image/avif' });
}

async function encodeGif(image) {
  if (!gifModule) gifModule = await import('../vendor/gif/gifenc.esm.js');
  const { GIFEncoder, quantize, applyPalette } = gifModule;
  const { data, width, height } = image;
  const palette = quantize(data, 256, { format: 'rgba4444', oneBitAlpha: true });
  const index = applyPalette(data, palette, 'rgba4444');
  const transparentIndex = palette.findIndex((c) => c[3] === 0);
  const gif = GIFEncoder();
  gif.writeFrame(index, width, height, { palette, transparent: transparentIndex >= 0, transparentIndex: Math.max(transparentIndex, 0) });
  gif.finish();
  return new Blob([gif.bytes()], { type: 'image/gif' });
}

/** BMP سی‌ودو یا بیست‌وچهار بیتی */
function encodeBmp({ data, width, height }) {
  const rowSize = Math.floor((24 * width + 31) / 32) * 4;
  const buffer = new ArrayBuffer(54 + rowSize * height);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  view.setUint16(0, 0x4d42, true);
  view.setUint32(2, buffer.byteLength, true);
  view.setUint32(10, 54, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 24, true);
  view.setUint32(34, rowSize * height, true);
  view.setInt32(38, 2835, true);
  view.setInt32(42, 2835, true);
  for (let y = 0; y < height; y++) {
    let out = 54 + (height - 1 - y) * rowSize;
    for (let x = 0, i = y * width * 4; x < width; x++, i += 4) {
      bytes[out++] = data[i + 2]; bytes[out++] = data[i + 1]; bytes[out++] = data[i];
    }
  }
  return new Blob([buffer], { type: 'image/bmp' });
}

/** ICO با یک تصویر PNG داخل آن */
async function encodeIco(canvas, { width, height }) {
  const png = await canvas.convertToBlob({ type: 'image/png' });
  const header = new DataView(new ArrayBuffer(22));
  header.setUint16(2, 1, true);
  header.setUint16(4, 1, true);
  header.setUint8(6, width % 256);
  header.setUint8(7, height % 256);
  header.setUint16(10, 1, true);
  header.setUint16(12, 32, true);
  header.setUint32(14, png.size, true);
  header.setUint32(18, 22, true);
  return new Blob([header.buffer, png], { type: 'image/x-icon' });
}

async function encode(canvas, ctx, size, format, quality) {
  const pixels = () => ctx.getImageData(0, 0, size.width, size.height);
  switch (format) {
    case 'jpg': case 'png': case 'webp': {
      const blob = await nativeEncode(canvas, format, quality);
      if (!blob) throw new Error('UNSUPPORTED');
      return blob;
    }
    case 'avif': return (await nativeEncode(canvas, 'avif', quality)) || encodeAvif(pixels(), quality);
    case 'gif': return encodeGif(pixels());
    case 'bmp': return encodeBmp(pixels());
    case 'tiff': {
      const image = pixels();
      return new Blob([loadTiff().encodeImage(image.data.buffer, size.width, size.height)], { type: 'image/tiff' });
    }
    case 'ico': return encodeIco(canvas, size);
    default: throw new Error('UNSUPPORTED');
  }
}

self.onmessage = async ({ data: job }) => {
  const { id } = job;
  let source;
  try {
    if (job.type === 'capabilities') {
      const canvas = new OffscreenCanvas(2, 2);
      canvas.getContext('2d').fillRect(0, 0, 2, 2);
      const webp = !!(await nativeEncode(canvas, 'webp', 80));
      self.postMessage({ id, result: { webp } });
      return;
    }
    source = await decode(job);
    checkSize(source.width, source.height);
    if (job.type === 'probe') {
      const scale = Math.min(1, 240 / Math.max(source.width, source.height));
      const size = { width: Math.max(1, Math.round(source.width * scale)), height: Math.max(1, Math.round(source.height * scale)) };
      const { canvas } = draw(source, size);
      const thumb = await canvas.convertToBlob({ type: 'image/png' });
      self.postMessage({ id, result: { width: source.width, height: source.height, thumb } });
      return;
    }
    const size = targetSize(source, job.options);
    checkSize(size.width, size.height);
    const { format, quality, background } = job.options;
    self.postMessage({ id, progress: 0.4 });
    const needsBackground = format === 'jpg' || format === 'bmp';
    const { canvas, ctx } = draw(source, size, needsBackground ? background : null);
    self.postMessage({ id, progress: 0.6 });
    const blob = await encode(canvas, ctx, size, format, quality);
    self.postMessage({ id, result: { blob, width: size.width, height: size.height } });
  } catch (error) {
    const code = error instanceof RangeError || /memory|allocation/i.test(error.message) ? 'MEMORY' : error.message;
    self.postMessage({ id, error: code });
  } finally {
    if (source && source.close) source.close();
  }
};
