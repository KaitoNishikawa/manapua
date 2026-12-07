# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Manapua (always capitalized in user-visible text; identifiers, event names and the `manapua_` file prefix stay lowercase) is a Manifest V3 Chrome extension for sentence mining Japanese from Netflix and YouTube into Anki. **Yomitan does the dictionary lookups and creates the card.** Manapua only does two things to that card: it overwrites the `sentence` field with the user's exact selection and appends a recorded MP3 clip (`[sound:manapua_<time>.mp3]`) to the `audio` field, all via AnkiConnect. Every other field is left as Yomitan made it. Chrome only; see README.md for the user-facing workflow.

## Commands

There is no build step, bundler, package.json or test suite. Plain JS is loaded as-is (load the repo folder via `chrome://extensions` → Load unpacked; reload the extension *and* the video tab after changes).

- Syntax-check everything: `for f in $(find src -name '*.js'); do node --check "$f"; done`
- Validate the manifest: `python3 -c 'import json;json.load(open("manifest.json"))'`
- `src/content/subtitles.js` (the parsers) has no DOM dependencies and can be exercised from node by loading it with a stub `MP` global.

## Architecture

### Four execution contexts

1. **Page world** (`src/page/*-page.js`, `world: "MAIN"`, document_start): the only code that can touch the sites' own JS. Netflix: the internal player API (`netflix.appContext.state.playerApp.getAPI().videoPlayer`); always seek with its `seek(ms)`, because setting `video.currentTime` crashes Netflix. Also wraps EME (`createMediaKeys`/`setMediaKeys`) to detect hardware DRM. YouTube: hooks fetch/XHR to capture the player's own `/api/timedtext` responses.
2. **Isolated content scripts** (`src/content/`): the overlay, Mine button and mining popup. Talks to the page world through `manapua:page-request` / `manapua:page-response` CustomEvents with JSON-string details (`MP.pageCall`).
3. **Service worker** (`src/background.js`): AnkiConnect relay (with one `requestPermission` per worker lifetime), cross-origin subtitle fetches, the `mine` command (Alt+K), the right-click "Manapua settings" menu, and tab-capture plumbing. Left-clicking the toolbar icon opens `src/popup.*` (On/Off switch stored as the `enabled` setting, plus a Settings button); opening it on Netflix arms tab capture via the worker's `popup-arm` handler.
4. **Offscreen document** (`src/offscreen.*`): holds tab-capture streams, plays them back through an AudioContext (otherwise the tab goes silent) and records with MediaRecorder.

### Content-script conventions

- All isolated-world scripts share one global scope; everything hangs off `const MP = {}` defined in `core.js`. **Load order in `manifest.json` matters**: a file can only use what earlier files define. Add new files to that list.
- `MP.el(tag, props, children)` is the DOM builder used everywhere (supports `className`, `text`, `on*`, `data-*`, plain properties).
- `early.js` runs at document_start and installs a window *capture* keydown listener that forwards to `globalThis.manapuaKeyHandler`, so Manapua's shortcuts run before Netflix's own listeners.
- Settings defaults live in `src/shared/settings.js` (`MANAPUA_DEFAULTS`), shared by content scripts, the worker (`importScripts`) and the options page. Adding a setting means adding it there and to `src/options.*`.

### Site adapters

`adapters.js` defines one adapter per site (`isWatchPage`, `getVideo`, `info`, `loadTrack`, `controls`, `seek`, `play`, `pause`); `MP.currentAdapter()` picks one. Site-specific logic belongs in the adapter or the page script, not in `ui.js`. The subtitle overlay and Mine bar live in `#mp-layer`, which is mounted inside the adapter's `playerEl()` when it has one (YouTube) so they scroll with the page; positions in `_positionOnVideo` are therefore relative to the layer, and its CSS is scoped to `#mp-layer`, not `#mp-root`. Controls visibility (used to show the Mine button and lift the subtitle overlay) is detected from the site's own controls, e.g. Netflix `[data-uia="timeline-bar"]` and YouTube `.ytp-autohide`.

### Audio capture (the hard part)

Netflix audio is DRM-protected, so clips are recorded **in real time** by seeking to just before the range, playing, and recording (`recorder.js` → `MP.recordRange`). There's about 0.8 s of unrecorded lead-in before `t0`. `capture.js` has three modes:

- `element`: `video.captureStream()`, used for YouTube.
- `tab`: `chrome.tabCapture` stream id passed to the offscreen document. It needs a user invocation of the extension on that tab (toolbar click / Alt+K) first.
- `system`: `getDisplayMedia` with system audio. It's used for Netflix when hardware DRM (PlayReady / HW_SECURE robustness) is detected or a recording comes back silent, because Media Foundation playback bypasses Chrome's audio entirely. `getDisplayMedia` must be called synchronously inside the click handler, before any `await`.

Recordings are decoded with `decodeAudioData`, edited non-destructively in `MP.AudioEditor` (`audio.js`: a list of removed ranges with undo/redo, zoom/scroll view window), then encoded to mono 44.1 kHz MP3 with the vendored lamejs (`vendor/lame.min.js`, LGPL).

### Mining popup flow (`ui.js`, `MP.App`)

Steps: `select` → `card` → `record` → `edit` → `preview` → `done`. `MP_STAGES` groups them into the 3-stage stepper (Sentence / Audio / Card).

- **New card:** `MP.anki.Watcher` polls `deck:<watchDeck> added:1` to spot the card Yomitan just created.
- **Sentence:** what goes on the card is `_finalSentence()`, the user's manual edit if it matches the current selection, otherwise the transcript text. Cues are joined by `_cueJoiner()`: a full-width space `　` for Japanese/Chinese tracks, a normal space otherwise. Inline furigana like 石田（いしだ） is deliberately kept in cue text.
- **Recording range:** handled by `_ensureRange()` and the `MP.Timeline` strip (`timeline.js`). It defaults to the selected cues' timing plus padding. A recording made for a different range or selection is "stale"; this shows a warning but still lets the user continue.
- **Preview:** shows each field in Manapua's own styling, deliberately **not** the user's Anki template HTML.
- **Writing the note:** `MP.anki.computeFields` / `applyToNote`. Re-saving replaces any earlier `manapua_` sound tag rather than duplicating it.

### Performance pitfalls (learned the hard way)

- **No `backdrop-filter` (blur) over the video.** The popup backdrop used `backdrop-filter: blur(3px)`; on Netflix (hardware/DRM video) re-blurring the video on every repaint made dragging in the popup (timeline, waveform) lag behind the cursor and rubber-band. YouTube was unaffected. Darken with a plain translucent background instead.
- **Keep polled page-script handlers cheap.** `pollMedia` calls the page script's `info` every 1.5 s; Netflix's `timedTextUrls()` (a walk over the player's object graph) only runs on demand in `trackUrl`, never in `info`.
- Canvas views (`MP.Timeline`, `MP.AudioEditor`) redraw via `requestDraw()` (once per animation frame) and measure their boxes once per drag; pointer handlers only update state.

## User preferences for this repo

- Manapua has no note-type setting: it works with any note type that has the configured sentence and audio fields. The defaults are deck `yomi` and fields `sentence` / `audio`, all configurable in Options, so don't hard-code them. (The user's own note type is `Basic  v2`, two spaces, with fields Front, Back, sentence, reading, other, audio; that's just their setup, not a requirement.)
- UI is a light theme with restrained, Duolingo-inspired styling.
