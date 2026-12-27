import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Resvg } from '@resvg/resvg-js';
import { projectDir, revisionDir, save, takeDir, takeFile, uid } from './store.mjs';

export const rate = 48000;
const fps = 30, width = 720, height = 1280;
const assetImage = /\.(png|jpe?g|webp)$/i;
export function ffmpeg(args) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    p.stderr.on('data', data => { stderr = (stderr + data).slice(-4000); });
    p.once('error', reject);
    p.once('close', code => code === 0 ? resolve() : reject(new Error(stderr.trim() || `FFmpeg exited (${code})`)));
  });
}
export async function decodeTake(id, take) {
  const dir = takeDir(id, take), pcm = path.join(dir, 'voice.pcm'), tmp = path.join(dir, `voice.${uid()}.tmp`);
  try {
    await ffmpeg(['-i', takeFile(id, take), '-map', '0:a:0', '-ac', '1', '-ar', String(rate), '-f', 's16le', tmp]);
    const samples = (await fs.stat(tmp)).size / 2;
    if (!Number.isInteger(samples) || samples < rate * 0.12) throw new Error('No usable speech audio was decoded.');
    const handle = await fs.open(tmp, 'r');
    try { await handle.sync(); } finally { await handle.close(); }
    await fs.rename(tmp, pcm);
    return samples;
  } finally { await fs.rm(tmp, { force: true }); }
}
export function timeline(lines) {
  let sample = 0, frame = 0;
  return lines.map(line => {
    const start = sample;
    sample += line.take.samples;
    const endFrame = Math.ceil(sample * fps / rate);
    const frames = endFrame - frame;
    frame = endFrame;
    return { ...line, start, end: sample, frames };
  });
}
function stamp(samples) {
  const ms = Math.round(samples * 1000 / rate);
  return [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60].map(n => String(n).padStart(2, '0')).join(':') + ',' + String(ms % 1000).padStart(3, '0');
}
export const srt = rows => rows.map((line, i) => `${i + 1}\n${stamp(line.start)} --> ${stamp(line.end)}\n${line.text}\n`).join('\n');
const xml = value => String(value).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&apos;' }[c]));
const chars = text => Array.from(text);
function wrap(text, limit) {
  const words = text.split(/\s+/).flatMap(word => {
    const pieces = chars(word), items = [];
    while (pieces.length > limit) items.push(pieces.splice(0, limit).join(''));
    return [...items, pieces.join('')];
  });
  const lines = [''];
  for (const word of words) {
    const i = lines.length - 1, combined = lines[i] ? `${lines[i]} ${word}` : word;
    if (chars(combined).length <= limit) lines[i] = combined;
    else lines.push(word);
  }
  return lines;
}
const theme = [ ['#102c26','#d4f8a6','#276451'],['#232246','#e0d5ff','#514383'],['#382320','#ffceab','#834933'],['#183043','#bfe8ff','#315a75'] ];
const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;
const renderPng = (file, body) => fs.writeFile(file, new Resvg(svg(body), { font: { defaultFontFamily: 'Arial', sansSerifFamily: 'Arial' } }).render().asPng());
function art(index) {
  const [bg, mint, accent] = theme[index % theme.length];
  const x = 360 + (index % 3 - 1) * 85;
  return `<defs><radialGradient id="light"><stop stop-color="${accent}"/><stop offset="1" stop-color="${bg}"/></radialGradient><pattern id="grid" width="52" height="52" patternUnits="userSpaceOnUse"><path d="M 52 0 L 0 0 0 52" fill="none" stroke="${mint}" opacity=".14"/></pattern></defs><rect width="720" height="1280" fill="${bg}"/><rect width="720" height="1280" fill="url(#light)"/><rect width="720" height="1280" fill="url(#grid)"/>${[221,272,323].map(r => `<circle cx="${x}" cy="610" r="${r}" fill="none" stroke="${mint}" opacity=".23" stroke-width="2"/>`).join('')}<path d="M-130 865 Q 310 720 816 340" fill="none" stroke="${mint}" opacity=".43" stroke-width="3"/><circle cx="${x}" cy="610" r="146" fill="${accent}" opacity=".7"/>`;
}
function foreground(title, line, index) {
  const [, mint] = theme[index % theme.length];
  const size = chars(line.text).some(c => c.codePointAt(0) > 0x2fff) ? 24 : 32;
  const captions = wrap(line.text, size === 32 ? 30 : 24);
  const step = size + 12, startY = 1100 - captions.length * step;
  const label = line.visual ? wrap(line.visual, 16) : [];
  const headlines = !line.file ? label.map((text, at) => `<text x="360" y="${515 + at * 66}" fill="${mint}" font-size="53" font-weight="700" text-anchor="middle">${xml(text)}</text>`).join('') : '';
  return `<g font-family="Arial, sans-serif"><rect x="40" y="64" width="640" height="64" rx="26" fill="#101616" opacity=".90"/><text x="66" y="104" fill="#f2f4eb" font-size="23" font-weight="700">${xml(chars(title).slice(0,30).join(''))}</text><text x="655" y="104" text-anchor="end" fill="${mint}" font-size="21">${String(index + 1).padStart(2,'0')}</text>${headlines}<rect x="40" y="${startY - 14}" width="640" height="${captions.length * step + 22}" rx="24" fill="#101616" opacity=".91"/>${captions.map((line, i) => `<text x="360" y="${startY + size + i * step}" fill="white" font-size="${size}" font-weight="700" text-anchor="middle">${xml(line)}</text>`).join('')}</g>`;
}
export async function render(project) {
  const rows = timeline(project.lines);
  const directory = revisionDir(project.id, project.revision);
  const work = path.join(directory, uid());
  await fs.mkdir(work, { recursive: true, mode: 0o700 });
  try {
    const concat = [], audio = path.join(work, 'voice.pcm');
    for (const [index, line] of rows.entries()) {
      const front = path.join(work, 'front.png'), back = path.join(work, 'back.png');
      await renderPng(front, foreground(project.title, line, index));
      const visual = line.file && path.join(projectDir(project.id), line.file);
      if (!visual) await renderPng(back, art(index));
      const output = `shot-${index}.mp4`;
      concat.push(`file '${output}'`);
      const loop = visual && assetImage.test(visual) ? ['-loop', '1', '-framerate', '30'] : [];
      const base = visual ? `fps=30,scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=0x101616,setsar=1,tpad=stop_mode=clone:stop_duration=${line.frames / fps + 1}` : `scale=1440:2560,zoompan=z='min(1+on*0.00065,1.15)':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=${line.frames}:s=720x1280:fps=30,setsar=1`;
      await ffmpeg([...loop, '-i', visual || back, '-i', front, '-filter_complex_threads', '1', '-filter_complex', `[0:v]${base}[base];[base][1:v]overlay=format=auto,format=yuv420p[v]`, '-map', '[v]', '-an', '-frames:v', String(line.frames), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-threads', '2', path.join(work, output)]);
      const pcm = await fs.readFile(path.join(takeDir(project.id, line.take.id), 'voice.pcm'));
      if (pcm.length !== line.take.samples * 2) throw new Error(`Saved audio changed on line ${index + 1}.`);
      await fs.appendFile(audio, pcm, { mode: 0o600 });
    }
    const manifest = path.join(work, 'shots.txt'), mp4 = path.join(work, 'preview.mp4');
    await fs.writeFile(manifest, concat.join('\n'));
    await ffmpeg(['-f','concat','-safe','1','-i',manifest,'-f','s16le','-ar',String(rate),'-ac','1','-i',audio,'-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac','-b:a','160k','-movflags','+faststart',mp4]);
    await fs.rename(mp4, path.join(directory, 'preview.mp4'));
    await fs.writeFile(path.join(directory, 'captions.srt'), srt(rows), { flush: true, mode: 0o600 });
    save(path.join(directory, 'ready.json'), { revision: project.revision, seconds: rows.at(-1).end / rate });
  } finally { await fs.rm(work, { recursive: true, force: true }); }
}
