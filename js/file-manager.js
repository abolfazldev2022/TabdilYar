/** تشخیص نوع واقعی فایل از روی بایت‌های ابتدای آن (نه فقط پسوند) و مدیریت ورودی */
const ascii = (bytes, start, length) => String.fromCharCode(...bytes.slice(start, start + length));
const startsWith = (bytes, ...sig) => sig.every((b, i) => bytes[i] === b);

export async function sniff(file) {
  const bytes = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  const image = (format) => ({ kind: 'image', format });
  const video = (format) => ({ kind: 'video', format });

  if (startsWith(bytes, 0xff, 0xd8, 0xff)) return image('jpg');
  if (startsWith(bytes, 0x89, 0x50, 0x4e, 0x47)) return image('png');
  if (ascii(bytes, 0, 4) === 'GIF8') return image('gif');
  if (ascii(bytes, 0, 2) === 'BM') return image('bmp');
  if (startsWith(bytes, 0x49, 0x49, 0x2a, 0x00) || startsWith(bytes, 0x4d, 0x4d, 0x00, 0x2a)) return image('tiff');
  if (startsWith(bytes, 0, 0, 1, 0)) return image('ico');
  if (ascii(bytes, 0, 4) === 'RIFF') {
    if (ascii(bytes, 8, 4) === 'WEBP') return image('webp');
    if (ascii(bytes, 8, 4) === 'AVI ') return video('avi');
  }
  if (ascii(bytes, 4, 4) === 'ftyp') {
    const size = Math.min(((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0, 128);
    const brand = ascii(bytes, 8, 4);
    const brands = ascii(bytes, 8, Math.max(size - 8, 4));
    if (brand === 'avif' || brand === 'avis') return image('avif');
    if (/^(heic|heix|hevc|hevx|heim|heis)$/.test(brand)) return image('heic');
    if (brand === 'mif1' || brand === 'msf1') return image(brands.includes('avif') ? 'avif' : 'heic');
    if (brand === 'qt  ') return video('mov');
    if (brand.startsWith('3g')) return video('3gp');
    return video('mp4');
  }
  if (['moov', 'mdat', 'wide'].includes(ascii(bytes, 4, 4))) return video('mov');
  if (startsWith(bytes, 0x1a, 0x45, 0xdf, 0xa3)) return video(ascii(bytes, 0, 64).includes('webm') ? 'webm' : 'mkv');
  if (ascii(bytes, 0, 3) === 'FLV') return video('flv');
  if (startsWith(bytes, 0x30, 0x26, 0xb2, 0x75)) return video('wmv');
  if (startsWith(bytes, 0, 0, 1, 0xba) || startsWith(bytes, 0, 0, 1, 0xb3)) return video('mpeg');
  if (bytes[0] === 0x47 && bytes[188] === 0x47) return video('ts');

  const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, '').trimStart();
  if (text.startsWith('<') && /<svg[\s>]/i.test(text)) return image('svg');
  // SVG با توضیحات طولانی در ابتدای فایل
  if (/^<(\?xml|!--|!DOCTYPE svg)/i.test(text) && /\.svg$/i.test(file.name)) return image('svg');
  return { kind: 'unknown', format: '' };
}

/** اتصال کلیک، صفحه‌کلید و Drag & Drop به یک ناحیه‌ی بارگذاری */
export function setupDropzone(zone, input, onFiles) {
  const open = () => input.click();
  zone.addEventListener('click', (e) => { if (e.target !== input) open(); });
  zone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
  });
  input.addEventListener('change', () => {
    if (input.files.length) onFiles([...input.files]);
    input.value = '';
  });
}

export function acceptDrops(area, zone, onFiles) {
  area.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('dragging'); });
  area.addEventListener('dragleave', (e) => { if (!area.contains(e.relatedTarget)) zone.classList.remove('dragging'); });
  area.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('dragging');
    if (e.dataTransfer.files.length) onFiles([...e.dataTransfer.files]);
  });
}
