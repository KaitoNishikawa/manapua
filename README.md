# manapua

A Chrome extension for sentence mining Japanese from **Netflix** and **YouTube** into Anki.

- **Subtitle overlay:** manapua draws the subtitles over the video as normal page text, so Yomitan's Shift+hover works on them directly. This replaces Subadub.
- **Transcript sidebar:** shows the whole episode's transcript, scrolled to where you paused. Yomitan works there too.
- **Sentence selection:** drag-select any span of the transcript, across several lines if you want. Exactly what you select goes on the card.
- **Audio:** manapua records the selected lines plus padding by replaying them in real time. Netflix audio is DRM-protected, so it can't be extracted directly. You can then trim, cut out dead space and preview the clip.
- **Card update:** after you approve the preview, manapua writes the sentence and the MP3 clip into the card Yomitan just created. Yomitan still provides the definition, pitch accent graph and word audio.

## Install (development)

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose
   `\\wsl.localhost\Ubuntu\home\nishikawak\projects\manapua`.
   If Chrome refuses to load from a WSL path, copy the folder to a Windows path and load that copy.
2. Anki must be running with AnkiConnect. The first time manapua talks to Anki, Anki asks whether to allow it. Click **Yes**.
3. Optional: open manapua's **Options** (right-click the toolbar icon) and click **Test connection**.

## Workflow

1. Watch with manapua's subtitles. Shift+hover any word for a Yomitan definition without leaving the video.
2. When you want a word, pause the video and click **＋** in the Yomitan popup to add the card.
3. manapua detects the new card in deck `yomi` and opens the panel. The line you Shift-hovered is pre-selected; if you didn't hover one, the line at the playhead is.
   - Drag-select to change the sentence, or use **+ previous line** / **+ next line**.
4. Click **⏺ Record**. The video jumps back and plays the lines (whole subtitles, plus 1.5 s on each side) while manapua records the tab's audio.
5. Edit the clip:
   - Click the waveform to play from that point.
   - Drag to select a section, then use **✂ Cut** (remove it) or **Keep only** (remove everything else).
   - **Fit to subs** trims the padding back to the subtitle timing.
6. Click **Preview card →**. Every field of the card is shown with its new value, and the sentence is still editable. Click **✓ Save to card**.

**Audio capture must be on for the tab.** Click the manapua toolbar icon or press **Alt+K** once per tab. Chrome only lets an extension capture a tab's audio after you invoke the extension on that tab. Pressing it again closes the panel.

**Netflix on some Windows PCs.** Chrome sometimes plays Netflix through Windows Media Foundation using hardware DRM. Its audio then never passes through Chrome, so tab capture records silence. manapua detects this from the DRM Netflix uses, or from a silent recording, and records **system audio** for Netflix instead:

1. The first time you click Record in a browsing session, Chrome asks what to share.
2. Choose **Entire screen** and turn on **Share system audio**.

The share stays on until you stop it from Chrome's sharing bar or the "stop" link in the panel. Anything else playing on the PC during a recording ends up in the clip. YouTube always uses tab audio. You can force either source for Netflix in Options.

**Order doesn't matter.** You can also open the panel first (Alt+K), pick the sentence, record, and then add the card in Yomitan. You can also use **Use last added card** to target the newest card yourself.

**Discard card** deletes the Yomitan card from Anki if you change your mind.

## What gets written to the card

With the defaults, which match the `Basic  v2` note type:

| Field      | Value                                                                    |
|------------|--------------------------------------------------------------------------|
| `sentence` | The selected text. Subtitles are joined with a full-width space `　`.    |
| `audio`    | Existing contents + `[sound:manapua_<time>.mp3]` (mono, 44.1 kHz, 128 kbps) |

Every other field is left exactly as Yomitan made it. Field names, deck, padding and append/replace mode are configurable in Options.

## Layout

```
manifest.json
src/background.js        service worker: AnkiConnect relay, subtitle fetch, tab-capture plumbing
src/offscreen.*          holds the tab audio stream, plays it through, records clips (MediaRecorder)
src/page/*-page.js       page-world scripts: Netflix player API / YouTube caption capture
src/content/*.js         overlay, sidebar, selection, recorder, audio editor, Anki client
src/options.*            settings page
vendor/lame.min.js       lamejs 1.2.1 MP3 encoder (LGPL, http://lame.sourceforge.net)
```

## Known limitations

- **Chrome/Chromium only:** Firefox can't capture DRM tab audio.
- **Recording is real time:** a 6-second clip takes about 6 seconds, and you'll hear it play.
- **Playback speed:** if you watch at a speed other than 1×, the clip is recorded at that speed.
- **Image subtitles:** some older Netflix titles only have image-based Japanese subtitles, and those can't be read.
- **YouTube:** manapua uses the caption file YouTube's own player downloads. If the captions don't load, turn on CC in YouTube once and choose Japanese.
- **Fullscreen:** the panel works in fullscreen, but Yomitan's popup only appears there if its fullscreen setting allows it.
