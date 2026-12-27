import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as store from './store.mjs';

const [command, arg, ...flags] = process.argv.slice(2);
const quiet = arg === '--no-open' || flags.includes('--no-open');
const entry = fileURLToPath(new URL('./server.mjs', import.meta.url));
const origin = `http://127.0.0.1:${Number(process.env.REEL_DUB_PORT || 43879)}`;
const root = store.root;
function accessKey() {
  store.mkdir(root);
  const file = path.join(root, 'access');
  try { fs.writeFileSync(file, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600, flush: true }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  return fs.readFileSync(file, 'utf8').trim();
}
async function start(key) {
  const ping = async () => {
    try { return (await (await fetch(`${origin}/${key}/health`, { signal: AbortSignal.timeout(700) })).json()).service === 'reel-dub'; }
    catch { return false; }
  };
  if (await ping()) return;
  if (spawnSync('ffmpeg', ['-version'], { stdio:'ignore' }).status !== 0) throw new Error('Install FFmpeg first (on macOS: brew install ffmpeg).');
  const fd = fs.openSync(path.join(root, 'server.log'), 'a', 0o600);
  try { spawn(process.execPath, [entry], { detached: true, stdio: ['ignore', fd, fd] }).unref(); }
  finally { fs.closeSync(fd); }
  for (let attempt = 0; attempt < 30; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 120));
    if (await ping()) return;
  }
  throw new Error(`Could not start Reel Dub. See ${path.join(root, 'server.log')}.`);
}
async function main() {
  if (command === 'list') {
    for (const p of store.list()) console.log(`${p.id}\t${p.lines.filter(l => l.take).length}/${p.lines.length}\t${p.title}`);
    return;
  }
  if (!['new', 'open'].includes(command) || (command === 'new' && (!arg || arg.startsWith('--')))) {
    console.log('Usage: npm run reel -- new script.json | open [project-id] | list\nAdd --no-open to report the project ID without opening the browser.');
    if (command && command !== '--help') process.exitCode = 1;
    return;
  }
  const key = accessKey();
  await start(key);
  let p;
  if (command === 'new') {
    const input = path.resolve(arg);
    p = store.create(store.read(input), path.dirname(input));
  } else p = arg && !arg.startsWith('--') ? store.project(arg) : store.list()[0];
  if (!p) throw new Error('No saved projects. Ask Pi to draft a script and start one.');
  // Only the desktop opener receives the authenticated URL, never CLI output.
  if (quiet) { console.log(`Project ID: ${p.id}`); return; }
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const result = spawnSync(opener, [`${origin}/${key}/app/${p.id}`], { stdio: 'ignore' });
  if (result.status !== 0) throw new Error(`Could not open the browser for project ${p.id}. Check the system’s default browser and try again.`);
  console.log(`Opened Reel Dub project ${p.id} in the browser.`);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
