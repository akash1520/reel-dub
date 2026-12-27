import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream';
import * as store from './store.mjs';
import { decodeTake, render } from './render.mjs';

const base = fileURLToPath(new URL('../web/', import.meta.url));
const port = Number(process.env.REEL_DUB_PORT || 43879);
const key = fs.readFileSync(path.join(store.root, 'access'), 'utf8').trim();
if (!/^[a-f0-9]{64}$/.test(key) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid local server configuration.');
const origin = `http://127.0.0.1:${port}`;
const jobs = new Map(), errors = new Map(), finishing = new Set();
let renderQueue = Promise.resolve();
const renderKey = p => `${p.id}:${p.revision}`;
const ready = p => fs.existsSync(path.join(store.revisionDir(p.id, p.revision), 'ready.json'));
function enqueue(p, retry = false) {
  const tag = renderKey(p);
  if (!store.complete(p) || ready(p) || jobs.has(tag) || (errors.has(tag) && !retry)) return;
  errors.delete(tag);
  jobs.set(tag, 'queued');
  renderQueue = renderQueue.then(async () => {
    try {
      const current = store.project(p.id);
      if (current.revision !== p.revision || !store.complete(current)) return;
      jobs.set(tag, 'rendering');
      await render(p);
    } catch (error) {
      console.error(`Render ${tag}:`, error);
      errors.set(tag, 'Could not build this preview. Your takes are saved. Try again; if it still fails, ask Pi to check the local render log.');
    } finally { jobs.delete(tag); }
  });
}
function state(id) {
  const p = store.project(id);
  const tag = renderKey(p);
  if (store.complete(p)) enqueue(p);
  return {
    id: p.id, title: p.title, revision: p.revision,
    lines: p.lines.map(({ text, take, draft }) => ({ text, take: take ? { seconds: take.samples / 48000 } : null, draft: draft ? { id: draft.id, chunks: store.chunkCount(id, draft.id) } : null })),
    preview: !store.complete(p) ? 'waiting' : ready(p) ? 'ready' : errors.has(tag) ? 'failed' : jobs.get(tag) || 'queued',
    error: errors.get(tag) || null,
  };
}
async function body(req, limit) {
  let size = 0;
  const parts = [];
  // Consume the request even when rejecting it so the browser can read the 413 response.
  for await (const part of req) {
    size += part.length;
    if (size <= limit) parts.push(part);
    if (size > limit * 2) { req.destroy(); throw store.problem(413, 'Payload too large.'); }
  }
  if (size > limit) throw store.problem(413, 'Payload too large.');
  return Buffer.concat(parts);
}
function json(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}
function send(req, res, file, type, download) {
  const size = fs.statSync(file).size;
  const headers = { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' };
  if (download) headers['Content-Disposition'] = `attachment; filename="${download}"`;
  let start = 0, end = size - 1, status = 200;
  if (req.headers.range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (m && (m[1] || m[2])) {
      if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); }
      else start = Math.max(0, size - Number(m[2]));
    }
    if (!m || (!m[1] && !m[2]) || start > end || start < 0) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return;
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    headers['Content-Length'] = end - start + 1;
  }
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || !size) res.end();
  else pipeline(fs.createReadStream(file, { start, end }), res, () => {});
}
const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; media-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
  res.setHeader('Permissions-Policy', 'microphone=(self), camera=()');
  try {
    if (req.headers.host !== `127.0.0.1:${port}`) throw store.problem(404, 'Not found.');
    const [secret, section, id, action, index, take, part, ...extra] = new URL(req.url, origin).pathname.slice(1).split('/');
    if (secret !== key) throw store.problem(404, 'Not found. Launch the project from Pi.');
    const method = req.method;
    const get = method === 'GET' || method === 'HEAD';
    if (!get && req.headers.origin !== origin) throw store.problem(403, 'This tool only accepts requests from its local window.');
    if (get && section === 'health' && !id) return json(res, { service: 'reel-dub' });
    const assets = { 'app.css': 'text/css', 'app.js': 'text/javascript' };
    if (get && Object.hasOwn(assets, section) && !id) return send(req, res, path.join(base, section), `${assets[section]}; charset=utf-8`);
    if (get && section === 'app' && id && !action) {
      store.project(id);
      return send(req, res, path.join(base, 'index.html'), 'text/html; charset=utf-8');
    }
    if (section !== 'api' || !id || extra.length) throw store.problem(404, 'Not found.');
    const p = store.project(id), i = /^\d+$/.test(index ?? '') ? Number(index) : -1;
    if (get && action === 'state' && !index) return json(res, state(id));
    if (get && ['preview', 'export', 'captions'].includes(action) && index === String(p.revision) && !take) {
      if (!store.complete(p) || !ready(p)) throw store.problem(409, 'This preview is not ready.');
      const directory = store.revisionDir(id, index);
      const name = p.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 75) || 'reel';
      if (action === 'captions') return send(req, res, path.join(directory, 'captions.srt'), 'application/x-subrip', `${name}.srt`);
      return send(req, res, path.join(directory, 'preview.mp4'), 'video/mp4', action === 'export' ? `${name}.mp4` : undefined);
    }
    if (get && action === 'listen' && p.lines[i]?.take && !take) return send(req, res, store.takeFile(id, p.lines[i].take.id), p.lines[i].take.mime);
    if (method === 'POST' && action === 'retry' && !index) { enqueue(p, true); return json(res, state(id)); }
    if (method === 'POST' && action === 'begin' && !take) return json(res, { take: store.begin(id, i, (await body(req, 200)).toString()) });
    if (method === 'PUT' && action === 'chunk' && /^\d+$/.test(part ?? '')) {
      if (finishing.has(take)) throw store.problem(409, 'This take is being saved.');
      const bytes = await body(req, 512_000);
      if (finishing.has(take)) throw store.problem(409, 'This take is being saved.');
      store.append(id, i, take, Number(part), bytes);
      return json(res, { saved: true });
    }
    if (method === 'POST' && ['finish','discard'].includes(action) && take && !part) {
      if (finishing.has(take)) throw store.problem(409, 'This take is being saved.');
      if (action === 'finish') {
        finishing.add(take);
        try {
          store.assemble(id, i, take);
          let samples;
          try { samples = await decodeTake(id, take); }
          catch (error) { console.error(error); throw store.problem(422, 'The saved chunks couldn’t be decoded. Discard the interrupted take and record the line again.'); }
          store.finish(id, i, take, samples);
        } finally { finishing.delete(take); }
      } else store.discard(id, i, take);
      return json(res, state(id));
    }
    throw store.problem(404, 'Not found.');
  } catch (error) {
    if (!error.status) console.error(error);
    if (!res.headersSent && !res.destroyed) json(res, { error: error.status ? error.message : 'Local request failed. Your saved files are unchanged.' }, error.status || 500);
    else res.destroy();
  }
});
server.listen(port, '127.0.0.1', () => {
  for (const p of store.list()) enqueue(p);
  console.log(`Reel Dub listening at ${origin}`);
});
