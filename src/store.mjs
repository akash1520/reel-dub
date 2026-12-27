import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';

const dataHome = process.platform === 'darwin'
  ? path.join(homedir(), 'Library/Application Support/Reel Dub')
  : path.join(process.env.XDG_DATA_HOME || path.join(homedir(), '.local/share'), 'reel-dub');
export const root = path.resolve(process.env.REEL_DUB_HOME || dataHome);
export const uid = () => randomUUID();
export const problem = (status, message) => Object.assign(new Error(message), { status });
const isId = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
export const mkdir = dir => fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
export const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
export function atomic(file, bytes) {
  const temporary = `${file}.${uid()}.tmp`;
  try {
    fs.writeFileSync(temporary, bytes, { mode: 0o600, flush: true });
    fs.renameSync(temporary, file);
    const fd = fs.openSync(path.dirname(file), 'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  } finally { fs.rmSync(temporary, { force: true }); }
}
export const save = (file, data) => atomic(file, JSON.stringify(data, null, 2) + '\n');
export function projectDir(id) {
  if (!isId(id)) throw problem(404, 'Project not found.');
  return path.join(root, 'projects', id);
}
const meta = id => path.join(projectDir(id), 'project.json');
export function project(id) {
  if (!fs.existsSync(meta(id))) throw problem(404, 'Project not found.');
  return read(meta(id));
}
export function list() {
  const dir = path.join(root, 'projects');
  mkdir(dir);
  return fs.readdirSync(dir).filter(id => isId(id) && fs.existsSync(meta(id))).map(project).sort((a, b) => b.updated.localeCompare(a.updated));
}
const useful = (value, max) => typeof value === 'string' && value.trim() && value.trim().length <= max;
const mediaExt = /^\.(mp4|mov|webm|m4v|png|jpe?g|webp)$/i;
export function create(spec, base) {
  if (!useful(spec?.title, 100) || !Array.isArray(spec.lines) || !spec.lines.length || spec.lines.length > 60) throw problem(400, 'Provide a title and 1–60 script lines.');
  const id = uid(), dir = projectDir(id);
  const lines = spec.lines.map((row, index) => {
    const { text, visual, media } = typeof row === 'string' ? { text: row } : row || {};
    if (!useful(text, 250) || (visual != null && !useful(visual, 70))) throw problem(400, `Invalid script or visual title on line ${index + 1}.`);
    const asset = media == null ? null : path.resolve(base, String(media));
    const ext = asset && path.extname(asset).toLowerCase();
    if (asset && (!mediaExt.test(ext) || !fs.existsSync(asset) || !fs.statSync(asset).isFile())) throw problem(400, `Missing or unsupported local visual on line ${index + 1}.`);
    return { text: text.trim().replace(/\s+/g, ' '), visual: visual?.trim(), asset, file: asset ? `visual-${index}${ext}` : null };
  });
  mkdir(dir);
  try {
    const p = { id, title: spec.title.trim(), revision: 0, updated: new Date().toISOString(), lines: lines.map(({asset, file, ...line}) => {
      if (asset) fs.copyFileSync(asset, path.join(dir, file));
      return { ...line, file, take: null, draft: null };
    }) };
    save(meta(id), p);
    return p;
  } catch (error) { fs.rmSync(dir, { recursive: true, force: true }); throw error; }
}
const getLine = (p, i) => {
  if (!Number.isInteger(i) || !p.lines[i]) throw problem(404, 'Line not found.');
  return p.lines[i];
};
function update(p) {
  p.updated = new Date().toISOString();
  save(meta(p.id), p);
  return p;
}
export const takeDir = (id, take) => {
  if (!isId(take)) throw problem(404, 'Take not found.');
  return path.join(projectDir(id), 'takes', take);
};
export const takeFile = (id, take) => path.join(takeDir(id, take), 'source');
const checkDraft = (p, i, take) => {
  const line = getLine(p, i);
  if (!line.draft || line.draft.id !== take) throw problem(409, 'This recording was replaced in a different tab.');
  return line;
};
export function begin(id, i, mime) {
  const p = project(id), line = getLine(p, i);
  if (line.draft) throw problem(409, 'Recover or discard the interrupted take before recording again.');
  if (typeof mime !== 'string' || !/^audio\/(webm|mp4|ogg)(?:;[^\r\n]{1,120})?$/i.test(mime)) throw problem(400, 'Unsupported browser audio format.');
  const take = uid();
  mkdir(takeDir(id, take));
  line.draft = { id: take, mime };
  update(p);
  return take;
}
export function chunkCount(id, take) {
  return fs.readdirSync(takeDir(id, take)).filter(name => /^\d{5}\.part$/.test(name)).length;
}
export function append(id, i, take, index, bytes) {
  checkDraft(project(id), i, take);
  if (!Number.isInteger(index) || index < 0 || index >= 600 || !bytes.length || bytes.length > 512_000) throw problem(400, 'Invalid audio chunk or recording exceeds the limit.');
  const file = path.join(takeDir(id, take), `${String(index).padStart(5, '0')}.part`);
  if (fs.existsSync(file) && fs.readFileSync(file).equals(bytes)) return;
  if (index !== chunkCount(id, take)) throw problem(409, 'Audio chunks arrived out of order.');
  atomic(file, bytes);
}
export function assemble(id, i, take) {
  checkDraft(project(id), i, take);
  const dir = takeDir(id, take);
  const parts = fs.readdirSync(dir).filter(name => /^\d{5}\.part$/.test(name)).sort();
  if (!parts.length) throw problem(422, 'No microphone audio reached disk.');
  const output = path.join(dir, `source.${uid()}.tmp`);
  try {
    const fd = fs.openSync(output, 'wx', 0o600);
    try { for (const part of parts) fs.writeFileSync(fd, fs.readFileSync(path.join(dir, part))); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(output, takeFile(id, take));
  } finally { fs.rmSync(output, { force: true }); }
}
export function finish(id, i, take, samples) {
  const p = project(id), line = checkDraft(p, i, take);
  if (!Number.isSafeInteger(samples) || samples < 5760) throw problem(422, 'That take was too short. Discard it and record the line again.');
  line.take = { id: take, samples, mime: line.draft.mime };
  line.draft = null;
  p.revision++;
  return update(p);
}
export function discard(id, i, take) {
  const p = project(id), line = checkDraft(p, i, take);
  line.draft = null;
  return update(p);
}
export const complete = p => p.lines.every(line => line.take && !line.draft);
export const revisionDir = (id, revision) => path.join(projectDir(id), 'renders', String(revision));
