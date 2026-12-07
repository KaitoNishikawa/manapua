# Manapua

A Chrome extension for mining sentences in foreign languages from **Netflix** and **YouTube** into Anki.

- **Subtitle overlay:** Manapua draws the subtitles over the video as normal page text, so Yomitan's Shift+hover works on them directly. 
- **Mining popup:** a 3-step popup over the paused video: pick the sentence and make the card, record and edit the audio, then preview and save.

The result in Anki (customizable): 

<img src="assets/guide/7-anki.png" alt="The finished card in Anki: 高い with its reading, pitch accent graph and definitions, the mined sentence, and play buttons for the word audio and the sentence clip" width="480">

## Install

You'll need:

- **Chrome** 116 or newer (other Chromium browsers may work, Firefox doesn't).
- **Anki** (desktop) with the [AnkiConnect](https://ankiweb.net/shared/info/2055492159) add-on.
- **[Yomitan](https://yomitan.wiki/)**, set up to create Anki cards.

Then install Manapua:

1. Download `manapua-<version>.zip` from the [latest release](https://github.com/KaitoNishikawa/manapua/releases/latest) and unzip it. (A Chrome Web Store listing is in review.)
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the unzipped folder.
3. Keep Anki running. The first time Manapua talks to Anki, Anki asks whether to allow it. Click **Yes**.
4. Optional: click the toolbar icon, then **⚙ Settings** (or right-click the icon and choose **Manapua Settings**), and click **Test connection**. By default Manapua watches deck `yomi` and writes to fields named `sentence` and `audio`. Any note type with those two fields works; change the names to match your Yomitan setup.

To work on Manapua itself, clone this repo and load the repo folder with **Load unpacked** instead. After changing code, reload the extension and the video tab.

Clicking the toolbar icon opens a small popup with an **On/Off** switch. Off hides everything Manapua adds to the video page.

## Workflow

1. Watch with Manapua's subtitles. The round **字** button next to **Mine** turns Manapua's subtitles on and off. The round language button (e.g. **JA**) lists every subtitle track the video has; pick one. Manapua picks a track automatically: your Subtitle language from Settings if the video has it, otherwise the site's own default track, otherwise a human-made track over an auto-generated one.

   ![Manapua's subtitles over a YouTube video, with the JA track button, the 字 button and the green Mine button next to the player controls](assets/guide/1-watch.jpg)
2. When you want a word, click the green **Mine** button on the video, or press **Alt+K**. The button appears and fades with the player's own controls. 
3. **Select the sentence.** The line you last hovered with Yomitan's scan key held (Shift, Ctrl, Alt or Meta), or else the line at the playhead, is pre-selected. Drag the blue handles to grow or shrink the selection, or tap a line to select it. Click **Confirm sentence**.

   ![The Select the sentence step: two transcript lines highlighted between blue handles](assets/guide/2-select.png)
4. **Make the card.** The popup shows only your sentence. Click it to fix any transcription mistakes; your edit is what goes on the card. Shift+hover the word and click **＋** in Yomitan. Manapua spots the new card in deck `yomi`. Click **Continue**.
   - Already made the card? Click **Use the last card I added instead** to use the newest card in the deck. Manapua shows which card it is and when it was added. It refuses a card whose note type lacks your sentence or audio field, and warns when the card already has a sentence or Manapua clip that saving would replace. Closing the popup never offers to delete a card picked this way.

   ![The Now make the card step, with Yomitan's popup open over 高かった in the sentence](assets/guide/3-card.png)
5. **Record.** A strip of the video's timeline shows the subtitle lines, with yours in yellow. Drag its blue handles if the subtitle timing is off. Click the red button or press **Space**. The video jumps back and plays the lines (whole subtitles, plus the padding set in Settings, 0.25 s on each side by default) while Manapua records them, then the **Edit** page opens.

   ![The Record the audio step: a timeline strip with the selected lines in yellow between blue handles, and the red Record button](assets/guide/4-record.png)

   ![The Edit the audio step: the clip's waveform with a cut-out section and the editing buttons](assets/guide/5-edit.png)
   - **Re-record** (or Back) on the Edit page returns to the Record page; press Record there to record again.
   - **Space** plays and pauses.
   - Click+Drag across the waveform to select a part, then **✂ Cut** it (or press **Delete**/**Backspace**) or **Keep only** that part.
   - **Trim to sentence** cuts the padding down to the subtitle timing.
   - **Ctrl+Z** undoes and **Ctrl+Shift+Z** (or Ctrl+Y) redoes.
   - Zoom with **Ctrl+scroll** (or a trackpad pinch) over the waveform, the **−/+** buttons, or the **+**/**-** keys, and press **0** to see the whole clip. When zoomed in, scroll or drag the bar under the waveform to move along it. 
   - **Skip audio** saves the card with just the sentence and leaves the audio field as Yomitan made it.
6. **Check your card.** Every field is shown with its new value, and the sentence is still editable. Click **Save card**, then **Close**. 

   ![The Check your card step, showing the Front, Back and editable Sentence fields](assets/guide/6-check.png)


**Audio sources:**
- **YouTube** records straight from the video, with no setup.
- **Netflix** normally records the tab's audio. Chrome only allows that after you invoke the extension, so press **Alt+K** or open the toolbar popup. If you opened the popup with the Mine button, the Record step asks for this.

**Netflix on some Windows PCs.** Chrome sometimes plays Netflix through Windows Media Foundation using hardware DRM. Its audio then never passes through Chrome, so tab capture records silence. Manapua detects this from the DRM Netflix uses, or from a silent recording, and records system audio for Netflix instead:

1. The first time you click Record in a browsing session, Chrome asks what to share.
2. Choose **Entire screen** and turn on **Share system audio**.

The share stays on until you stop it from Chrome's sharing bar or the **Sharing screen · Stop** pill at the top of the popup. Anything else playing on the PC during a recording ends up in the clip. You can force either source for Netflix in Options.   

## What gets written to the card

Manapua works with any note type that has a sentence field and an audio field. With the default field names:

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
assets/guide/            screenshots for the welcome page and this README (arrows and labels are drawn into the images)
src/background.js        service worker: AnkiConnect relay, subtitle fetch, tab-capture plumbing
src/offscreen.*          holds the tab audio stream, plays it through, records clips (MediaRecorder)
src/page/*-page.js       page-world scripts: Netflix player API / YouTube caption capture
src/content/*.js         overlay, Mine button, popup, selection handles, capture, recorder, audio editor, Anki client
src/options.*            settings page
src/welcome.*            welcome page with a step-by-step guide, opened once on install (video guide URL in welcome.js)
vendor/lame.min.js       lamejs 1.2.1 MP3 encoder (LGPL, http://lame.sourceforge.net)
```

## Known limitations

- **Chrome/Chromium only:** Firefox can't capture DRM tab audio.
- **Recording is real time:** a 6-second clip takes about 6 seconds, and you'll hear it play.
- **Playback speed:** if you watch at a speed other than 1×, the clip is recorded at that speed.
- **Image subtitles:** some older Netflix titles only have image-based subtitles, and those can't be read.
- **YouTube:** Manapua uses the caption file YouTube's own player downloads. If the captions don't load, turn on CC in YouTube once and choose Japanese.
