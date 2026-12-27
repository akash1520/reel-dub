const $ = id => document.getElementById(id);
const [key, , id] = location.pathname.slice(1).split('/');
const api = `/${key}/api/${id}`;
const preview = $('preview'), audio = $('audio');
let model, selected = 0, phase = 'idle', recorder, stream, timer, previewRevision = null;
const firstUnfinished = p => p.lines.findIndex(line => line.draft || !line.take);
const reviewedKey = revision => `reel-dub:${id}:previewed:${revision}`;
function readLocal(key) { try { return localStorage.getItem(key); } catch { return null; } }
function saveLocal(key) { try { localStorage.setItem(key, '1'); } catch {} }
const seen = new Set();
async function request(route, method = 'GET', body) {
  const response = await fetch(`${api}/${route}`, { method, body });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'The local server did not save the request.');
  return data;
}
function notice(message, error = false) { $('notice').textContent = message; $('notice').dataset.error = String(error); }
function button(id, label, shortcut) {
  const node = $(id);
  node.textContent = label;
  if (shortcut) {
    const k = document.createElement('kbd');
    k.textContent = shortcut;
    node.append(' ', k);
  }
}
function updatePreview() {
  const ready = model.preview === 'ready';
  if (!ready && previewRevision !== null) {
    preview.pause(); preview.removeAttribute('src'); preview.load(); previewRevision = null;
  }
  if (ready && previewRevision !== model.revision) {
    previewRevision = model.revision;
    preview.src = `${api}/preview/${previewRevision}`;
  }
  const reviewed = ready && (seen.has(previewRevision) || readLocal(reviewedKey(previewRevision)));
  $('placeholder').hidden = ready;
  preview.hidden = !ready;
  $('export').hidden = !reviewed;
  $('captions').hidden = !reviewed;
  $('retry').hidden = model.preview !== 'failed';
  $('stage').textContent = { waiting:'Waiting for voice', queued:'Queued', rendering:'Building video…', ready:'Ready to review', failed:'Preview failed' }[model.preview];
  if (reviewed) {
    $('export').href = `${api}/export/${previewRevision}`;
    $('captions').href = `${api}/captions/${previewRevision}`;
  }
  $('previewNotice').textContent = model.error || (ready ? reviewed ? 'This version is saved. Export downloads the video you just previewed.' : 'Play your reel to enable export.' : model.preview === 'waiting' ? 'Takes are saved to disk as you record.' : 'You can close this tab; the local render keeps running.');
}
function draw() {
  const line = model.lines[selected], idle = phase === 'idle';
  $('title').textContent = model.title;
  document.title = `${model.title} · Reel Dub`;
  $('lineTitle').textContent = `Line ${selected + 1}`;
  $('position').textContent = `${selected + 1} / ${model.lines.length}`;
  $('script').textContent = line.text;
  $('count').textContent = `${model.lines.filter(line => line.take).length} of ${model.lines.length} saved`;
  $('record').disabled = phase === 'saving' || phase === 'permission' || idle && Boolean(line.draft);
  $('record').classList.toggle('recording', phase === 'recording');
  button('record', phase === 'recording' ? 'Stop & save' : phase === 'permission' ? 'Opening microphone…' : phase === 'saving' ? 'Saving take…' : line.take ? 'Redo line' : 'Record line', ['recording','idle'].includes(phase) ? 'R' : null);
  $('listen').hidden = !idle || !line.take;
  $('recover').hidden = !idle || !line.draft?.chunks;
  $('discard').hidden = !idle || !line.draft;
  const items = model.lines.map(({ text, take, draft }, i) => {
    const item = document.createElement('li'), row = document.createElement('button');
    row.dataset.index = i;
    row.disabled = !idle;
    row.setAttribute('aria-current', String(i === selected));
    for (const [value, cls] of [[String(i + 1).padStart(2, '0'), 'mono'], [text, 'text'], [draft ? 'Interrupted' : take ? `${take.seconds.toFixed(1)} s · saved` : 'To record', 'status']]) {
      const content = document.createElement('span'); content.className = cls; content.textContent = value; row.append(content);
    }
    item.append(row); return item;
  });
  const scroll = $('lines').scrollTop;
  $('lines').replaceChildren(...items);
  $('lines').scrollTop = scroll;
  updatePreview();
}
function closeMic() {
  clearTimeout(timer);
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
}
function select(index) {
  if (phase !== 'idle' || !model?.lines[index]) return;
  selected = index;
  audio.pause(); audio.hidden = true;
  notice(model.lines[index].draft ? 'An interrupted take is on disk. Keep the saved portion or discard it. Your prior take is unchanged.' : 'Read at your own pace. Press R when you finish this line.');
  draw();
}
function saved(after, index) {
  model = after;
  const next = model.lines.findIndex((line, i) => i > index && (line.draft || !line.take));
  const other = firstUnfinished(model);
  selected = next >= 0 ? next : other >= 0 ? other : index;
  notice(other >= 0 ? `Line ${index + 1} saved. Press R when you’re ready to record the next line.` : 'All lines saved. Building the video preview.');
  $('lines').querySelector(`[data-index="${selected}"]`)?.scrollIntoView({ block:'nearest' });
}
async function reload() {
  try { model = await request('state'); } catch { /* keep last known state */ }
}
async function toggle() {
  if (!model) return;
  if (phase === 'recording') { if (recorder.state === 'recording') recorder.stop(); return; }
  if (phase !== 'idle' || model.lines[selected].draft) return;
  if (!navigator.mediaDevices?.getUserMedia || !globalThis.MediaRecorder) { notice('Recording is unavailable in this browser. Try Chrome or Safari.', true); return; }
  phase = 'permission';
  audio.pause(); audio.hidden = true; preview.pause();
  draw();
  const index = selected;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio:true, video:false });
    const mime = ['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus'].find(type => MediaRecorder.isTypeSupported(type));
    recorder = new MediaRecorder(stream, mime ? { mimeType:mime, audioBitsPerSecond:96000 } : {});
    const { take } = await request(`begin/${index}`, 'POST', recorder.mimeType || mime);
    let nextPart = 0, flushing = Promise.resolve(), uploadError;
    recorder.ondataavailable = event => {
      if (!event.data.size) return;
      const number = nextPart++;
      flushing = flushing.then(async () => {
        if (uploadError) return;
        try { await request(`chunk/${index}/${take}/${number}`, 'PUT', event.data); }
        catch (error) {
          uploadError = error;
          if (recorder.state === 'recording') recorder.stop();
        }
      });
    };
    recorder.onerror = () => {
      uploadError = new Error('The microphone stopped. Any acknowledged chunks remain on disk.');
      if (recorder.state === 'recording') recorder.stop();
    };
    recorder.onstop = async () => {
      phase = 'saving'; closeMic(); draw();
      try {
        await flushing;
        if (uploadError) throw uploadError;
        saved(await request(`finish/${index}/${take}`, 'POST'), index);
      } catch (error) {
        await reload();
        notice(`${error.message} Recover or discard any interrupted take before retrying.`, true);
      } finally { phase = 'idle'; draw(); }
    };
    recorder.start(500);
    phase = 'recording';
    timer = setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); }, 180_000);
    draw(); notice('Recording and saving as you speak. Press R or Stop & save when you finish.');
  } catch (error) {
    closeMic(); phase = 'idle'; await reload(); draw(); notice(error.message || 'Microphone unavailable.', true);
  }
}
async function handleDraft(action) {
  const index = selected, interrupted = model.lines[index].draft;
  if (!interrupted || phase !== 'idle') return;
  phase = 'saving'; draw();
  try {
    const response = await request(`${action}/${index}/${interrupted.id}`, 'POST');
    if (action === 'finish') saved(response, index);
    else { model = response; notice('Interrupted take discarded. Any earlier take is still saved.'); }
  } catch (error) { await reload(); notice(error.message, true); }
  finally { phase = 'idle'; draw(); }
}
$('record').onclick = toggle;
$('recover').onclick = () => handleDraft('finish');
$('discard').onclick = () => handleDraft('discard');
$('listen').onclick = () => {
  preview.pause();
  audio.hidden = false;
  audio.src = `${api}/listen/${selected}?rev=${model.revision}`;
  audio.play().catch(() => notice('Could not play the saved take in this browser.', true));
};
$('retry').onclick = async () => {
  try { model = await request('retry', 'POST'); draw(); } catch (error) { notice(error.message, true); }
};
$('lines').onclick = e => {
  const row = e.target.closest('[data-index]');
  if (row) select(Number(row.dataset.index));
};
preview.addEventListener('playing', () => {
  if (previewRevision === null) return;
  audio.pause();
  seen.add(previewRevision); saveLocal(reviewedKey(previewRevision)); updatePreview();
});
preview.addEventListener('error', () => { if (previewRevision !== null) $('previewNotice').textContent = 'The MP4 could not be played in this browser. Try opening the same project in Chrome or Safari.'; });
document.addEventListener('keydown', e => {
  if (!e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'r' && !e.target.matches('input,textarea,[contenteditable],video,audio')) { e.preventDefault(); void toggle(); }
});
window.addEventListener('pagehide', closeMic);
(async () => {
  try {
    model = await request('state');
    selected = Math.max(0, firstUnfinished(model));
    select(selected);
  } catch (error) { notice(error.message, true); }
  setInterval(async () => {
    if (phase !== 'idle' || !model || !['queued','rendering'].includes(model.preview)) return;
    const snapshot = model;
    try {
      const next = await request('state');
      if (phase === 'idle' && model === snapshot) { model = next; updatePreview(); }
    } catch { $('previewNotice').textContent = 'Local server disconnected. Ask Pi to reopen your saved project.'; }
  }, 1200);
})();
