/** تعریف قالب‌ها و Codecها و ساخت دستور FFmpeg (تابع‌های خالص) */
export const VIDEO_CODECS = {
  h264: { label: 'H.264', encoder: 'libx264', crf: { min: 0, max: 51, high: 18, medium: 23, low: 30 } },
  vp8: { label: 'VP8', encoder: 'libvpx', crf: { min: 4, max: 63, high: 8, medium: 16, low: 32 } },
  mpeg4: { label: 'MPEG-4', encoder: 'mpeg4', crf: { min: 1, max: 31, high: 3, medium: 5, low: 10 }, q: true },
  wmv2: { label: 'WMV2', encoder: 'wmv2', crf: { min: 1, max: 31, high: 3, medium: 5, low: 10 }, q: true },
  flv1: { label: 'Sorenson (FLV1)', encoder: 'flv', crf: { min: 1, max: 31, high: 3, medium: 5, low: 10 }, q: true },
  mpeg2: { label: 'MPEG-2', encoder: 'mpeg2video', crf: { min: 1, max: 31, high: 3, medium: 5, low: 10 }, q: true },
  copy: { label: 'کپی بدون فشرده‌سازی (سریع)', encoder: null },
};

/**
 * رمزگذارهایی که در Core 0.12.10 وجود دارند ولی در آزمایش مرورگر کار نکردند:
 * VP9 با خطای memory access out of bounds متوقف می‌شود و x265 هیچ‌وقت تمام نمی‌شود.
 */
export const UNSTABLE = { mp4: ['H.265 / HEVC'], mkv: ['H.265 / HEVC'], webm: ['VP9'] };

/** copyVideo / copyAudio: Codecهایی که بدون رمزگذاری دوباره در این قالب قرار می‌گیرند */
export const CONTAINERS = [
  { id: 'mp4', label: 'MP4', muxer: 'mp4', video: ['h264', 'copy'], audio: 'aac', copyVideo: ['h264', 'hevc', 'mpeg4'], copyAudio: ['aac', 'mp3'] },
  { id: 'mkv', label: 'MKV', muxer: 'matroska', video: ['h264', 'copy'], audio: 'aac', copyVideo: ['h264', 'hevc', 'mpeg4', 'vp8', 'vp9', 'av1', 'mpeg2video', 'mpeg1video'], copyAudio: ['aac', 'mp3', 'opus', 'vorbis', 'flac', 'ac3', 'mp2'] },
  { id: 'webm', label: 'WebM', muxer: 'webm', video: ['vp8', 'copy'], audio: 'libvorbis', copyVideo: ['vp8', 'vp9'], copyAudio: ['opus', 'vorbis'] },
  { id: 'mov', label: 'MOV', muxer: 'mov', video: ['h264', 'copy'], audio: 'aac', copyVideo: ['h264', 'hevc', 'mpeg4'], copyAudio: ['aac', 'mp3'] },
  { id: 'avi', label: 'AVI', muxer: 'avi', video: ['mpeg4'], audio: 'libmp3lame', copyVideo: [], copyAudio: ['mp3', 'ac3'] },
  { id: 'wmv', label: 'WMV', muxer: 'asf', video: ['wmv2'], audio: 'wmav2', copyVideo: [], copyAudio: ['wmav2'] },
  { id: 'flv', label: 'FLV', muxer: 'flv', video: ['flv1', 'h264'], audio: 'libmp3lame', copyVideo: [], copyAudio: [] },
  { id: 'mpg', label: 'MPEG', muxer: 'mpeg', video: ['mpeg2'], audio: 'mp2', copyVideo: [], copyAudio: ['mp2'] },
  { id: '3gp', label: '3GP', muxer: '3gp', video: ['h264'], audio: 'aac', copyVideo: [], copyAudio: ['aac'] },
  { id: 'gif', label: 'GIF', muxer: 'gif', video: [], audio: null, copyVideo: [], copyAudio: [] },
];

export const MIME_TYPES = {
  mp4: 'video/mp4', mkv: 'video/x-matroska', webm: 'video/webm', mov: 'video/quicktime', avi: 'video/x-msvideo',
  wmv: 'video/x-ms-wmv', flv: 'video/x-flv', mpg: 'video/mpeg', '3gp': 'video/3gpp', gif: 'image/gif',
};

/** کوچک‌سازی بر اساس ضلع کوتاه‌تر؛ هیچ‌وقت بزرگ‌نمایی نمی‌شود. ابعاد همیشه زوج است. */
function scaleFilter(resolution) {
  if (!resolution) return 'crop=trunc(iw/2)*2:trunc(ih/2)*2';
  return `scale=w='if(gt(iw,ih),-2,trunc(min(${resolution},iw)/2)*2)':h='if(gt(iw,ih),trunc(min(${resolution},ih)/2)*2,-2)'`;
}

/**
 * @param {object} o تنظیمات کاربر
 * @returns {string[]} آرگومان‌های FFmpeg
 */
export function buildArgs(o, input, output) {
  const container = CONTAINERS.find((c) => c.id === o.container);
  const args = ['-hide_banner', '-y'];
  if (o.start) args.push('-ss', String(o.start));
  args.push('-i', input);
  if (o.end !== null) args.push('-t', String(Math.max(0.1, o.end - (o.start || 0))));

  if (o.container === 'gif') {
    args.push('-filter_complex',
      `[0:v]fps=${o.gifFps},scale='min(${o.gifWidth},iw)':-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`,
      '-an', '-loop', '0', '-f', 'gif', output);
    return args;
  }

  const codec = VIDEO_CODECS[o.vcodec];
  args.push('-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn');
  if (o.vcodec === 'copy') {
    args.push('-c:v', 'copy');
  } else {
    const filters = [scaleFilter(o.resolution)];
    // MPEG-2 فقط نرخ فریم استاندارد را می‌پذیرد
    let fps = o.container === 'mpg' ? ([24, 25, 30, 60].includes(o.fps) ? o.fps : 25) : o.fps;
    // در GIF متحرک، مکث فریم آخر باید حفظ شود
    const hold = o.gifDuration && !o.start && o.end === null;
    if (hold) fps ||= 25;
    if (fps) filters.push(`fps=${fps}`);
    if (hold) filters.push('tpad=stop_mode=clone:stop_duration=10', `trim=duration=${o.gifDuration}`);
    args.push('-vf', filters.join(','), '-c:v', codec.encoder, '-pix_fmt', 'yuv420p');

    const value = o.rateMode === 'crf' ? o.crf : codec.crf[o.preset];
    if (o.rateMode === 'bitrate') args.push('-b:v', `${o.bitrate}k`);
    else if (codec.q) args.push('-q:v', String(value));
    else if (o.vcodec === 'vp8') args.push('-crf', String(value), '-b:v', '4M');
    else args.push('-crf', String(value));

    if (o.vcodec === 'h264') args.push('-preset', 'veryfast');
    if (o.vcodec === 'vp8') args.push('-deadline', 'realtime', '-cpu-used', '5');
    if (o.container === '3gp') args.push('-profile:v', 'baseline');
  }

  if (o.audioMode === 'remove') args.push('-an');
  else if (o.audioMode === 'copy') args.push('-c:a', 'copy');
  else {
    args.push('-c:a', container.audio, '-b:a', '128k');
    if (container.id === 'flv') args.push('-ar', '44100');
    if (['wmv', 'mpg', 'avi', 'flv'].includes(container.id)) args.push('-ac', '2');
  }

  if (o.container === 'mp4' || o.container === 'mov') args.push('-movflags', '+faststart');
  args.push('-f', container.muxer, output);
  return args;
}
