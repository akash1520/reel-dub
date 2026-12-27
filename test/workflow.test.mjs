import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';

const home = await fs.mkdtemp(path.join(os.tmpdir(), 'reel-dub-test-'));
process.env.REEL_DUB_HOME = home;
const store = await import('../src/store.mjs');
const { ffmpeg, timeline, srt } = await import('../src/render.mjs');

test('captions use contiguous sample offsets, and shot frames do not accumulate rounding drift', () => {
  const rows = timeline(Array.from({ length: 60 }, () => ({ text: 'Line', take: { samples: 25000 } })));
  assert.equal(rows.reduce((n, row) => n + row.frames, 0), Math.ceil(60 * 25000 / 1600));
  assert.equal(rows[0].end, rows[1].start);
  assert.match(srt(rows), /00:00:00,000 --> 00:00:00,521\nLine\n\n2\n00:00:00,521 -->/);
});

test('interrupted retake survives restart and auto-render produces a seekable, persistent export', { timeout: 60_000 }, async () => {
  const holder = net.createServer().listen(0, '127.0.0.1');
  await once(holder, 'listening');
  const port = holder.address().port;
  await new Promise(resolve => holder.close(resolve));
  const key = 'a'.repeat(64);
  await fs.writeFile(path.join(home, 'access'), key);
  const origin = `http://127.0.0.1:${port}`;
  const base = `${origin}/${key}`;
  let server, log = '';
  async function start() {
    server = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, REEL_DUB_PORT: String(port) }, stdio: ['ignore','pipe','pipe'] });
    server.stderr.on('data', data => { log += data; });
    for (let i = 0; i < 50; i++) {
      try { if ((await fetch(`${base}/health`)).ok) return; } catch {}
      await wait(70);
    }
    assert.fail(log || 'Server did not start');
  }
  async function stop() {
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const exited = once(server, 'exit'); server.kill('SIGKILL'); await exited;
  }
  try {
    const visual = path.join(home, 'short.mp4');
    await ffmpeg(['-f','lavfi','-i','color=c=orange:s=270x480:r=30:d=0.20','-f','lavfi','-i','anoisesrc=d=0.2','-shortest','-c:v','libx264','-c:a','aac',visual]);
    const p = store.create({ title:'Kitchen & garden', lines: [{ text:'Flowers in a row.', visual:'In the garden' }, { text:'Seedlings < sprouts.', media:visual }] }, home);
    assert.ok((await fs.stat(path.join(store.projectDir(p.id), p.lines[1].file))).size);
    const api = `${base}/api/${p.id}`;
    const req = (route, method = 'GET', body, headers = {}) => fetch(`${api}/${route}`, { method, body, headers: { origin, ...headers } });
    const state = async () => (await req('state')).json();
    const noise = path.join(home, 'voice.webm');
    await ffmpeg(['-f','lavfi','-i','anoisesrc=color=pink:duration=1.15:sample_rate=48000','-c:a','libopus',noise]);
    const voice = await fs.readFile(noise);
    const audioPart = (i, id, n, bytes) => req(`chunk/${i}/${id}/${n}`, 'PUT', bytes);
    async function draft(i) {
      const res = await req(`begin/${i}`,'POST','audio/webm;codecs=opus');
      assert.equal(res.status, 200, await res.clone().text());
      return (await res.json()).take;
    }
    async function finish(i, id) {
      const result = await req(`finish/${i}/${id}`, 'POST');
      assert.equal(result.status, 200, await result.clone().text());
      return result.json();
    }
    await start();
    const bin = path.join(home, 'bin'), opened = path.join(home, 'opened-browser-url');
    await fs.mkdir(bin);
    await fs.writeFile(path.join(bin, process.platform === 'darwin' ? 'open' : 'xdg-open'), '#!/bin/sh\nprintf "%s" "$1" > "$REEL_DUB_TEST_OPENED"\nprintf "%s\\n" "$1"\n', { mode: 0o700 });
    const cli = args => execFileSync(process.execPath, ['src/cli.mjs', 'open', p.id, ...args], {
      encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, REEL_DUB_PORT: String(port), REEL_DUB_TEST_OPENED: opened },
    });
    const quiet = cli(['--no-open']);
    assert.ok(!quiet.includes(key) && !quiet.includes(origin), 'Headless CLI output exposed the browser access URL');
    assert.match(quiet, /Project ID:/);
    await assert.rejects(fs.stat(opened), { code: 'ENOENT' });
    const normal = cli([]);
    assert.ok(!normal.includes(key) && !normal.includes(origin), 'Browser launch output exposed the browser access URL');
    assert.ok((await fs.readFile(opened, 'utf8')) === `${base}/app/${p.id}`, 'Only the browser opener should receive the authenticated URL');
    assert.equal((await fetch(`${origin}/wrong/api/${p.id}/state`)).status, 404);
    assert.equal((await req('begin/0','POST','audio/webm',{ origin:'https://example.com' })).status, 403);
    const first = await draft(0);
    assert.equal((await audioPart(0, first, 1, voice)).status,409);
    const mid = Math.floor(voice.length / 2);
    assert.equal((await audioPart(0, first, 0, voice.subarray(0, mid))).status,200);
    assert.equal((await audioPart(0, first, 0, voice.subarray(0, mid))).status,200);
    assert.equal((await audioPart(0, first, 1, voice.subarray(mid))).status,200);
    await finish(0, first);
    const interrupted = await draft(0);
    assert.equal((await audioPart(0, interrupted, 0, voice.subarray(0, mid))).status,200);
    await stop(); await start();
    const resumed = await state();
    assert.equal(resumed.lines[0].draft.chunks,1);
    assert.ok(resumed.lines[0].take.seconds > 1);
    assert.equal((await req(`discard/0/${interrupted}`, 'POST')).status, 200);
    assert.equal((await state()).revision, 1);
    assert.deepEqual(Buffer.from(await (await req('listen/0')).arrayBuffer()), voice);
    const second = await draft(1);
    assert.equal((await audioPart(1, second, 0, voice)).status,200);
    const pending = await finish(1, second);
    assert.equal(pending.revision, 2);
    for (let attempt = 0; attempt < 80; attempt++) {
      const status = await state();
      if (status.preview === 'ready') break;
      assert.notEqual(status.preview, 'failed', log);
      await wait(200);
    }
    assert.equal((await state()).preview, 'ready', log);
    await stop(); await start();
    assert.equal((await state()).preview, 'ready');
    const range = await req('preview/2', 'GET', undefined, { range:'bytes=0-99' });
    assert.equal(range.status, 206);
    assert.equal((await range.arrayBuffer()).byteLength, 100);
    const exported = await req('export/2');
    assert.equal(exported.headers.get('content-disposition'), 'attachment; filename="kitchen-garden.mp4"');
    const mp4 = path.join(home, 'export.mp4');
    const bytes = Buffer.from(await exported.arrayBuffer());
    assert.deepEqual(bytes, Buffer.from(await (await req('preview/2')).arrayBuffer()));
    await fs.writeFile(mp4, bytes);
    const { streams } = JSON.parse(execFileSync('ffprobe', ['-v','error','-show_streams','-of','json',mp4]));
    assert.deepEqual(streams.map(s => s.codec_name), ['h264','aac']);
    assert.deepEqual([streams[0].width,streams[0].height], [720,1280]);
    assert.ok(Math.abs(Number(streams[0].duration) - 2.3) < 1 / 30);
    assert.ok(Math.abs(Number(streams[1].duration) - 2.3) < 0.002);
    const captions = await (await req('captions/2')).text();
    assert.match(captions, /00:00:01,150 --> 00:00:02,300/);
    const third = await draft(0);
    assert.equal((await audioPart(0, third, 0, voice)).status,200);
    await finish(0, third);
    assert.equal((await req('export/2')).status,404);
  } finally {
    // Let a queued retake render reach a terminal state before deleting its files.
    await wait(1000);
    await stop(); await fs.rm(home, { recursive:true, force:true });
  }
});
