# Reel Dub

A local, voice-first reel recorder and Pi skill. Pi drafts the script and opens the project. You record one line at a time; the saved recordings determine the shot lengths and subtitle timings.

## Start

Requires Node 22+, FFmpeg, and a current browser on macOS or Linux.

```sh
npx skills add akash1520/reel-dub --skill reel-dub
```

This installs only the skill. **You install the companion separately**; the skill does not fetch, install, or update executable code. Review the source or choose a revision you trust before running any setup commands:

```sh
git clone https://github.com/akash1520/reel-dub.git ~/.local/share/reel-dub-app
cd ~/.local/share/reel-dub-app
npm ci --ignore-scripts
```

If using an existing reviewed checkout, set `REEL_DUB_APP_DIR` to its absolute path before launching your agent. In Pi, ask “Record my voice for a reel about …” or invoke `/skill:reel-dub`. If your agent is not in the installer, put `skills/reel-dub` in your agent's skill directory.

To run directly from the companion checkout: `node src/cli.mjs new examples/desk-reset.json`. The launcher opens the browser directly and prints a project ID, not the browser access URL.

Press **R** to start and stop a take. The recorder advances automatically. Click an earlier line and press **R** to redo that line. The final take triggers local video assembly. Play the preview to enable MP4 and SRT downloads. Export downloads the exact preview.

## Close and reopen

Ask Pi to reopen the reel or run `npm run reel -- open` (optionally pass a project ID from `npm run reel -- list`). Projects and previews are saved under `~/Library/Application Support/Reel Dub` on macOS or `$XDG_DATA_HOME/reel-dub` on Linux (defaults to `~/.local/share/reel-dub`). Set `REEL_DUB_HOME` to override the data directory. Don't delete that folder if you want to keep drafts. The localhost server continues rendering after the browser tab closes and retries unfinished previews the next time it starts. No uploads or accounts.

If you close or lose power **while recording**, incomplete data not yet acknowledged can be lost, and some browser audio formats may not decode an interrupted file. Already saved lines are preserved. Reopen to recover the captured portion if possible or discard it and redo that line. A retake replaces an earlier take only after it decodes and saves.

## Visuals

Animated cards are generated locally. The script can instead point to authorized local MP4, MOV, WebM, PNG, JPG or WebP assets. Original audio is ignored, video is fit without cropping, and short visuals hold their last frame. Output is a 720×1280, 30 fps H.264 MP4 with AAC voice and burned-in script captions. SRT timings use the same audio sample counts. This tool does not call a hosted video model.

`npm test` runs the local store and render integration tests (including the API and persisted preview).
