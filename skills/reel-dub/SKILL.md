---
name: reel-dub
description: Launch Reel Dub when asked to record a real voiceover, make a reel around the user's own voice, redo spoken script lines, or reopen a saved Reel Dub recording or preview.
---

# Reel Dub

## Locate the app

Use the companion app the user has already installed: `$REEL_DUB_APP_DIR` if set, otherwise `~/.local/share/reel-dub-app`. Require `src/cli.mjs` and the installed companion dependencies in that directory. If the companion or a prerequisite (Node.js 22+ or FFmpeg) is missing, stop and ask the user to complete the manual setup in the Reel Dub README. This skill does not download, install, update, or fetch app code or dependencies. Do not search the project being edited for a substitute launcher. Run the commands below from the configured app directory.

## Record a reel

1. **Resume** when asked to reopen prior work. Find the project with `node src/cli.mjs list`, then run `node src/cli.mjs open PROJECT_ID`. Do not create a replacement project.
2. **Draft** for a new reel. Use the user's brief and supplied wording to write short, spoken lines. Save JSON with `title` and `lines`; each line has `text` and an optional short `visual` title for the motion-card renderer. Do not pre-time the lines. See `examples/desk-reset.json` in the app repo.
3. **Visuals** are your responsibility. Pick brief-specific graphics or suitable authorized local stills/clips before launch. Add a `media` path to a line to use a matching local visual. Paths are relative to the script JSON or absolute; the app copies assets and ignores source audio. Without media the renderer creates a matching animated card. Use varied visual titles and avoid claiming an unreleased product is downloadable. Keep drafts outside the Git checkout.
4. **Launch** with `node src/cli.mjs new /absolute/path/to/script.json`. The launcher opens the local browser directly and reports only a project ID. **R** starts and stops/saves; it advances to the next unrecorded line. Selecting a saved line allows a retake without affecting the others.
5. **Review** stays with the user: the last saved line starts the render automatically. Play the assembled video in the browser before exporting MP4 or SRT. The project, takes and preview persist; do not wait in chat for the user to record. Never start the microphone from automation.

If the launcher reports a failure, check the local `server.log` in the app's data directory (see README); preserve project files.
