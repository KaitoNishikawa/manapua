# Manapua

A Chrome extension for sentence mining Japanese from **Netflix** and **YouTube** into Anki.

- **Subtitle overlay:** Manapua draws the subtitles over the video as normal page text, so Yomitan's Shift+hover works on them directly. This replaces Subadub.
- **Mining popup:** a 3-step popup over the paused video: pick the sentence and make the card, record and edit the audio, then preview and save.
- **Sentence selection:** iOS-style handles on the episode's transcript, across several lines if you want. Exactly what you select goes on the card.
- **Audio:** Manapua records the selected lines plus padding by replaying them in real time. Netflix audio is DRM-protected, so it can't be extracted directly. You can then trim, cut out dead space and preview the clip.
- **Card update:** when you save, Manapua writes the sentence and the MP3 clip into the card you made with Yomitan. Yomitan still provides the definition, pitch accent graph and word audio.

The result in Anki: Yomitan's word, reading, pitch accent and definitions, plus the sentence and its audio clip from Manapua.

<img src="docs/screenshots/7-anki.png" alt="The finished card in Anki: 高い with its reading, pitch accent graph and definitions, the mined sentence, and play buttons for the word audio and the sentence clip" width="480">

## Install (development)

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose
   `\\wsl.localhost\Ubuntu\home\nishikawak\projects\manapua`.
   If Chrome refuses to load from a WSL path, copy the folder to a Windows path and load that copy.
2. Anki must be running with AnkiConnect. The first time Manapua talks to Anki, Anki asks whether to allow it. Click **Yes**.
3. Optional: click the toolbar icon, then **⚙ Settings** (or right-click the icon and choose **Manapua settings**), and click **Test connection**.

Clicking the toolbar icon opens a small popup with an **On/Off** switch. Off hides everything Manapua adds to the video page.

## Workflow

1. Watch with Manapua's subtitles. Shift+hover any word for a Yomitan definition without leaving the video. The round **字** button next to Mine turns Manapua's subtitles on and off in that tab only (new tabs start from your last choice). Manapua never touches the site's own subtitles: turn those on or off in the player as usual. The round language button (e.g. **JA**) lists every subtitle track the video has; pick one to use it for this video. Manapua picks a track automatically: your Subtitle language from Settings if the video has it, otherwise the site's own default track, otherwise a human-made track over an auto-generated one.

   ![Manapua's subtitles over a YouTube video, with the JA track button, the 字 button and the green Mine button next to the player controls](docs/screenshots/1-watch.jpg)
2. When you want a word, click the green **Mine** button on the video, or press **Alt+K**. The button appears and fades with the player's own controls. The video pauses and the popup opens.
3. **Select the sentence.** The line you last hovered with Yomitan's scan key held (Shift, Ctrl, Alt or Meta), or else the line at the playhead, is pre-selected. Drag the blue handles to grow or shrink the selection, or tap a line to select it. Click **Confirm sentence**.

   ![The Select the sentence step: two transcript lines highlighted between blue handles](docs/screenshots/2-select.png)
4. **Make the card.** The popup shows only your sentence. Click it to fix any transcription mistakes; your edit is what goes on the card. Shift+hover the word and click **＋** in Yomitan. Manapua spots the new card in deck `yomi`. Click **Continue**.

   ![The Now make the card step, with Yomitan's popup open over 高かった in the sentence](docs/screenshots/3-card.png)
5. **Record.** A strip of the video's timeline shows the subtitle lines, with yours in yellow. Drag its blue handles if the subtitle timing is off. It zooms and scrolls like the waveform, and **Reset to subtitle timing** puts the handles back. Click the red button or press **Space**. The video jumps back and plays the lines (whole subtitles, plus the padding set in Settings, 0.25 s on each side by default) while Manapua records them, then the **Edit** page opens.

   ![The Record the audio step: a timeline strip with the selected lines in yellow between blue handles, and the red Record button](docs/screenshots/4-record.png)

   ![The Edit the audio step: the clip's waveform with a cut-out section and the editing buttons](docs/screenshots/5-edit.png)
   - **Re-record** (or Back) on the Edit page returns to the Record page; press Record there to record again. If you change the start/end or the sentence after recording, a message says so, but you can still continue with the clip you have.
   - **Space** plays and pauses; playback resumes where you paused. Clicking the waveform moves the playhead, and keeps playing only if it was already playing.
   - Drag across the waveform to select a part, then **✂ Cut** it (or press **Delete**/**Backspace**) or **Keep only** that part.
   - **Trim to sentence** cuts the padding down to the subtitle timing.
   - **Ctrl+Z** undoes and **Ctrl+Shift+Z** (or Ctrl+Y) redoes.
   - Zoom with **Ctrl+scroll** (or a trackpad pinch) over the waveform, the **−/+** buttons, or the **+**/**-** keys, and press **0** to see the whole clip. Zooming centres on the playhead. When zoomed in, scroll or drag the bar under the waveform to move along it. Playback scrolls the view to follow the playhead.
   - **Skip audio** saves the card with just the sentence and leaves the audio field as Yomitan made it.
6. **Check your card.** Every field is shown with its new value, and the sentence is still editable. Click **Save card**, then **Close**. The video stays paused until you play it.

   ![The Check your card step, showing the Front, Back and editable Sentence fields](docs/screenshots/6-check.png)

If you close the popup after making the card, Manapua asks whether to keep or delete it.

**Audio sources:**
- **YouTube** records straight from the video, with no setup.
- **Netflix** normally records the tab's audio. Chrome only allows that after you invoke the extension on the tab, so press **Alt+K** or open the toolbar popup once per tab. If you opened the popup with the Mine button, the Record step asks for this.

**Netflix on some Windows PCs.** Chrome sometimes plays Netflix through Windows Media Foundation using hardware DRM. Its audio then never passes through Chrome, so tab capture records silence. Manapua detects this from the DRM Netflix uses, or from a silent recording, and records **system audio** for Netflix instead:

1. The first time you click Record in a browsing session, Chrome asks what to share.
2. Choose **Entire screen** and turn on **Share system audio**.

The share stays on until you stop it from Chrome's sharing bar or the **Sharing screen · Stop** pill at the top of the popup. Anything else playing on the PC during a recording ends up in the clip. You can force either source for Netflix in Options.

## What gets written to the card

With the defaults, which match the `Basic  v2` note type:

| Field      | Value                                                                    |
|------------|--------------------------------------------------------------------------|
| `sentence` | The selected text. Subtitles are joined with a full-width space `　` (Japanese/Chinese) or a normal space (other languages). Inline furigana like 石田（いしだ） is kept. |
| `audio`    | Existing contents + `[sound:manapua_<time>.mp3]` (mono, 44.1 kHz, 128 kbps) |

Every other field is left exactly as Yomitan made it. Field names, deck and padding are configurable in Options.

## Layout

```
manifest.json
assets/                  logo (manapua-icon.svg) and the PNG icons rendered from it (icons/icon-16…128.png;
                         the 16/32/48 px renders use a thicker outline, stroke-width 11/9/8 instead of 7)
docs/screenshots/        README screenshots
src/background.js        service worker: AnkiConnect relay, subtitle fetch, tab-capture plumbing
src/offscreen.*          holds the tab audio stream, plays it through, records clips (MediaRecorder)
src/page/*-page.js       page-world scripts: Netflix player API / YouTube caption capture
src/content/*.js         overlay, Mine button, popup, selection handles, capture, recorder, audio editor, Anki client
src/options.*            settings page
vendor/lame.min.js       lamejs 1.2.1 MP3 encoder (LGPL, http://lame.sourceforge.net)
```

## Known limitations

- **Chrome/Chromium only:** Firefox can't capture DRM tab audio.
- **Recording is real time:** a 6-second clip takes about 6 seconds, and you'll hear it play.
- **Playback speed:** if you watch at a speed other than 1×, the clip is recorded at that speed.
- **Image subtitles:** some older Netflix titles only have image-based Japanese subtitles, and those can't be read.
- **YouTube:** Manapua uses the caption file YouTube's own player downloads. If the captions don't load, turn on CC in YouTube once and choose Japanese.
- **Fullscreen:** the popup works in fullscreen, but Yomitan's popup only appears there if its fullscreen setting allows it.
