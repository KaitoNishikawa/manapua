/* manapua UI: subtitle overlay (Yomitan-scannable), transcript sidebar, sentence selection,
 * recording + audio editor, card target, preview, and apply-to-Anki. */
/* global MP, CSS, Highlight */
'use strict';

const MP_HOVER_TTL = 120000; // a shift-hovered line counts as "the word's line" for 2 minutes

/** Remove dangerous markup from Anki field HTML and return a DocumentFragment for preview. */
MP.sanitizeHtml = function sanitizeHtml(html) {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  doc.querySelectorAll('script,style,iframe,object,embed,link,meta,base,form,input,textarea').forEach((n) => n.remove());
  for (const el of doc.body.querySelectorAll('*')) {
    for (const a of [...el.attributes]) {
      const name = a.name.toLowerCase();
      if (name.startsWith('on')) el.removeAttribute(a.name);
      else if (/(^|:)(href|src)$/.test(name) && /^\s*javascript:/i.test(a.value)) el.removeAttribute(a.name);
    }
    if (el.tagName === 'IMG' && !/^(data:|https?:)/i.test(el.getAttribute('src') || '')) {
      el.replaceWith(doc.createTextNode(`[image ${el.getAttribute('src') || ''}]`));
    }
  }
  const frag = document.createDocumentFragment();
  while (doc.body.firstChild) frag.append(document.adoptNode(doc.body.firstChild));
  return frag;
};

MP.App = class App {
  /** Build the UI for a site adapter with the given settings. */
  constructor(adapter, settings) {
    this.adapter = adapter;
    this.settings = settings;
    this.media = { key: null, title: '', tracks: [], trackId: null, cues: [], status: 'idle', error: '' };
    this.panelOpen = false;
    this.sel = null;
    this.hover = null;
    this.rec = null;
    this.recording = null;
    this.note = null;
    this.armed = false;
    this.drm = null; // Netflix DRM in use, from the page script ({ keySystem, robustness, hardware })
    this.forceSystem = false; // set after a silent Netflix tab recording
    MP.capture.onChange = () => { this._renderStatus(); this._renderAudio(); };
    this.ankiOk = null;
    this.ankiError = '';
    this.preview = null;
    this.busy = '';
    this.discardArmed = false;
    this.activeIdx = [];
    this.lastUserScroll = 0;
    this.rows = [];
    this._buildDom();
    this._bindGlobal();
    this._tick = this._tick.bind(this);
    requestAnimationFrame(this._tick);
  }

  // ------------------------------------------------------------ DOM skeleton

  /** Create the static DOM: root, overlay, panel sections, preview layer, toast. */
  _buildDom() {
    const el = MP.el;
    this.overlay = el('div', { id: 'mp-overlay' });
    this.trackSelect = el('select', { className: 'mp-track', title: 'Subtitle track', onchange: () => this._onTrackChange() });
    this.overlayToggle = el('input', { type: 'checkbox', onchange: () => this._setOverlay(this.overlayToggle.checked) });
    this.statusEl = el('div', { className: 'mp-status' });
    this.transcript = el('div', { className: 'mp-transcript' });
    this.sentenceSec = el('section', { className: 'mp-sec' });
    this.audioSec = el('section', { className: 'mp-sec' });
    this.cardSec = el('section', { className: 'mp-sec' });
    this.drawer = el('div', { className: 'mp-drawer' }, [this.sentenceSec, this.audioSec, this.cardSec]);
    this.previewEl = el('div', { className: 'mp-preview', hidden: true });
    this.toastEl = el('div', { className: 'mp-toast', hidden: true });

    this.panel = el('div', { id: 'mp-panel', hidden: true }, [
      el('div', { className: 'mp-header' }, [
        el('span', { className: 'mp-logo', text: 'manapua' }),
        this.trackSelect,
        el('label', { className: 'mp-check', title: 'Show manapua subtitles over the video (Shift+hover them for Yomitan)' },
          [this.overlayToggle, 'Overlay']),
        el('button', { className: 'mp-icon', title: 'Settings', text: '⚙', onclick: () => MP.bg('open-options').catch(() => {}) }),
        el('button', { className: 'mp-icon', title: 'Close (Esc)', text: '×', onclick: () => this.closePanel() }),
      ]),
      this.statusEl,
      this.transcript,
      this.drawer,
      this.previewEl,
    ]);

    this.root = el('div', { id: 'mp-root' }, [this.overlay, this.panel, this.toastEl]);
    document.body.append(this.root);
    this._renderAll();
  }

  /** Global listeners: event isolation from the player, selection capture, fullscreen, hover tracking. */
  _bindGlobal() {
    // Keep keys/clicks inside manapua from reaching Netflix/YouTube's shortcuts and play/pause handlers.
    for (const type of ['keydown', 'keyup', 'keypress', 'click', 'dblclick', 'mouseup', 'pointerup', 'wheel']) {
      this.root.addEventListener(type, (e) => {
        if (type === 'keydown' && e.key === 'Escape') this._onEscape();
        e.stopPropagation();
      });
    }
    document.addEventListener('mouseup', () => setTimeout(() => this._captureSelection(), 0), true);
    document.addEventListener('fullscreenchange', () => this._reparent());

    const markHover = (e) => {
      if (!e.shiftKey) return;
      const host = e.target.closest && e.target.closest('[data-cue]');
      if (host) this.hover = { i: +host.dataset.cue, at: Date.now() };
    };
    this.overlay.addEventListener('mousemove', markHover);
    this.transcript.addEventListener('mousemove', markHover);
    this.transcript.addEventListener('wheel', () => { this.lastUserScroll = Date.now(); }, { passive: true });

    this.transcript.addEventListener('click', (e) => {
      const ts = e.target.closest('.mp-ts');
      if (!ts) return;
      const cue = this.media.cues[+ts.parentElement.dataset.cue];
      if (cue) this.adapter.seek(cue.start).catch((err) => this.toast(err.message, 'error'));
    });
  }

  /** Move the root into the fullscreen element (only it and its descendants are visible in fullscreen). */
  _reparent() {
    const fs = document.fullscreenElement;
    const host = fs && fs !== document.documentElement && fs.tagName !== 'VIDEO' ? fs : document.body;
    if (this.root.parentElement !== host) host.append(this.root);
  }

  /** Escape closes the preview, or the panel. */
  _onEscape() {
    if (this.preview) this._closePreview();
    else this.closePanel();
  }

  // ------------------------------------------------------------ Panel open/close

  /** Show the panel; selects the current line if nothing is selected. */
  openPanel() {
    this.panelOpen = true;
    this.root.classList.add('mp-open');
    this.panel.hidden = false;
    if (!this.sel && this.media.cues.length) {
      const i = this._defaultCueIndex();
      if (i >= 0) this._selectCue(i, true);
    }
    this.refreshCaptureStatus();
    this._renderAll();
    this._scrollToRow(this.sel ? this.sel.s : this._defaultCueIndex(), 'center');
  }

  /** Hide the panel (state is kept). */
  closePanel() {
    this.panelOpen = false;
    this.root.classList.remove('mp-open');
    this.panel.hidden = true;
    if (this.rec && this.rec.editor) this.rec.editor.stop();
    if (document.activeElement && this.root.contains(document.activeElement)) document.activeElement.blur();
  }

  /** Toolbar icon / Alt+K: opens the panel; a second press closes it once capture is on. */
  onActionClicked({ armed, wasArmed, armError }) {
    this.armed = armed;
    if (armError) this.toast(`Couldn't start audio capture: ${armError}`, 'error');
    if (!this.panelOpen) this.openPanel();
    else if (wasArmed) this.closePanel();
    this._renderStatus();
  }

  /** Ask the service worker whether this tab's audio is being captured. */
  async refreshCaptureStatus() {
    try {
      this.armed = !!(await MP.bg('capture-status')).armed;
    } catch (e) {
      this.armed = false;
    }
    this._renderStatus();
  }

  // ------------------------------------------------------------ Media / tracks

  /** Called periodically: detect a new title/episode and load its subtitles. */
  async pollMedia() {
    if (!this.adapter.isWatchPage()) {
      if (this.media.key) this._resetMedia(null);
      return;
    }
    let info;
    try {
      info = await this.adapter.info();
    } catch (e) {
      return;
    }
    if (!info || !info.ready) return;
    if (info.drm && JSON.stringify(info.drm) !== JSON.stringify(this.drm)) {
      this.drm = info.drm;
      this._renderStatus();
      this._renderAudio();
    }
    if (info.mediaKey !== this.media.key) {
      this._resetMedia(info);
    } else if (JSON.stringify(info.tracks.map((t) => t.id)) !== JSON.stringify(this.media.tracks.map((t) => t.id))) {
      this.media.tracks = info.tracks;
      this._renderTrackSelect();
    }
    // Auto-pick a track until one has been chosen (the track list can arrive after the title does).
    if (this.media.trackId || !info.tracks.length) return;
    const track = this._pickTrack(info.tracks);
    if (track) {
      await this.loadTrack(track.id);
      return;
    }
    const lang = this.settings.subtitleLanguage;
    const imageOnly = info.tracks.some((t) => t.language.startsWith(lang) && t.isImageBased);
    const error = imageOnly
      ? `This title's ${lang} subtitles are images, which can't be read as text.`
      : `No "${lang}" subtitles found. Pick a track above.`;
    if (this.media.error !== error) {
      this.media.status = 'error';
      this.media.error = error;
      this._renderedCues = null;
      this._renderAll();
    }
  }

  /** Clear per-title state when the title changes. */
  _resetMedia(info) {
    this.media = {
      key: info ? info.mediaKey : null,
      title: info ? info.title : '',
      tracks: info ? info.tracks : [],
      trackId: null,
      cues: [],
      status: info ? 'loading' : 'idle',
      error: '',
    };
    this.sel = null;
    this.hover = null;
    this._dropRecording();
    this._renderAll();
  }

  /** Choose the default track: configured language, preferring (non-)CC per settings and human-made over auto. */
  _pickTrack(tracks) {
    const lang = this.settings.subtitleLanguage.toLowerCase();
    const cands = tracks.filter((t) => t.usable && (t.language === lang || t.language.startsWith(`${lang}-`)));
    const score = (t) => (t.isCC === this.settings.preferClosedCaptions ? 0 : 1) + (t.isAuto ? 2 : 0);
    cands.sort((a, b) => score(a) - score(b));
    return cands[0] || null;
  }

  /** Load a subtitle track by id. */
  async loadTrack(id) {
    const track = this.media.tracks.find((t) => t.id === id);
    if (!track) return;
    const key = this.media.key;
    this.media.trackId = id;
    this.media.status = 'loading';
    this.media.error = '';
    this._renderAll();
    try {
      const cues = await this.adapter.loadTrack(track);
      if (this.media.key !== key) return;
      this.media.cues = cues;
      this.media.status = cues.length ? 'ready' : 'error';
      this.media.error = cues.length ? '' : 'That track has no text cues.';
    } catch (e) {
      if (this.media.key !== key) return;
      this.media.status = 'error';
      this.media.error = e.message;
    }
    this.sel = null;
    this._dropRecording();
    this._renderAll();
    if (this.panelOpen) this.openPanel();
  }

  /** Track dropdown changed. */
  _onTrackChange() {
    const id = this.trackSelect.value;
    if (id) this.loadTrack(id);
  }

  /** Turn the overlay on/off and persist it. */
  _setOverlay(on) {
    this.settings.overlayEnabled = on;
    MP.saveSetting({ overlayEnabled: on });
    this._lastOverlayKey = null;
    this._updateNativeSubs();
  }

  /** Hide Netflix/YouTube's own subtitles while our overlay is showing. */
  _updateNativeSubs() {
    const hide = this.settings.overlayEnabled && this.settings.hideNativeSubs && this.media.cues.length > 0;
    document.documentElement.classList.toggle('mp-hide-native', hide);
  }

  // ------------------------------------------------------------ Per-frame: overlay + current line

  /** Animation loop: position the overlay, show active cues, highlight and follow the current line. */
  _tick() {
    requestAnimationFrame(this._tick);
    const video = this.adapter.getVideo();
    const cues = this.media.cues;
    if (!video || !cues.length || !this.adapter.isWatchPage()) {
      if (this._lastOverlayKey !== '') { this.overlay.replaceChildren(); this._lastOverlayKey = ''; }
      return;
    }
    const t = video.currentTime;
    const active = MP.subs.activeAt(cues, t);
    const key = active.join(',');

    const showOverlay = this.settings.overlayEnabled;
    const ovKey = showOverlay ? key : '';
    if (ovKey !== this._lastOverlayKey) {
      this._lastOverlayKey = ovKey;
      this.overlay.replaceChildren(...(showOverlay ? active : []).map((i) => MP.el('div', { className: 'mp-ov-cue', 'data-cue': i },
        cues[i].lines.map((line) => MP.el('div', { className: 'mp-ov-line', text: line })))));
    }
    this._positionOverlay(video);

    if (key !== this.activeIdx.join(',')) {
      for (const i of this.activeIdx) if (this.rows[i]) this.rows[i].classList.remove('mp-current');
      for (const i of active) if (this.rows[i]) this.rows[i].classList.add('mp-current');
      this.activeIdx = active;
      if (this.panelOpen && !video.paused && active.length && Date.now() - this.lastUserScroll > 4000) {
        this._scrollToRow(active[active.length - 1], 'center', true);
      }
    }
  }

  /** Place the overlay near the bottom of the visible video area, left of the panel. */
  _positionOverlay(video) {
    const r = video.getBoundingClientRect();
    const right = this.panelOpen ? Math.min(r.right, window.innerWidth - this.panel.offsetWidth) : r.right;
    const fontPx = Math.max(16, r.height * 0.048 * (this.settings.overlayScale || 1));
    const k = `${r.left}|${right}|${r.bottom}|${r.height}|${fontPx}`;
    if (k === this._lastPosKey) return;
    this._lastPosKey = k;
    const s = this.overlay.style;
    s.left = `${Math.max(0, r.left)}px`;
    s.width = `${Math.max(100, right - Math.max(0, r.left))}px`;
    s.bottom = `${Math.max(0, window.innerHeight - r.bottom + r.height * 0.09)}px`;
    s.fontSize = `${fontPx}px`;
  }

  // ------------------------------------------------------------ Transcript + selection

  /** Rebuild the transcript rows for the current cues. */
  _renderTranscript() {
    const cues = this.media.cues;
    const sig = cues.length ? cues : `${this.media.status}|${this.media.error}|${this.adapter.isWatchPage()}`;
    if (this._renderedCues === sig) return;
    this._renderedCues = sig;
    this.rows = cues.map((c, i) => MP.el('div', { className: 'mp-row', 'data-cue': i }, [
      MP.el('span', { className: 'mp-ts', text: MP.fmtTime(c.start), title: 'Jump here' }),
      MP.el('span', { className: 'mp-text', text: c.text }),
    ]));
    this.activeIdx = [];
    if (!cues.length) {
      const msg = this.media.status === 'loading' ? 'Loading subtitles…'
        : this.media.error || (this.adapter.isWatchPage() ? 'Waiting for the player…' : 'Open a video to see its transcript.');
      this.transcript.replaceChildren(MP.el('div', { className: 'mp-empty', text: msg }));
    } else {
      this.transcript.replaceChildren(...this.rows);
    }
    this._renderSelHighlight();
  }

  /** Scroll the transcript (only) so a row is centred. Avoids scrollIntoView, which can scroll the page too. */
  _scrollToRow(i, block = 'center', smooth = false) {
    const row = this.rows[i];
    if (!row || !this.panelOpen) return;
    const t = this.transcript;
    const offset = row.getBoundingClientRect().top - t.getBoundingClientRect().top + t.scrollTop;
    const top = block === 'center' ? offset - t.clientHeight / 2 + row.offsetHeight / 2 : offset;
    t.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' });
  }

  /** Line the user means by default: last Shift-hovered line (Yomitan lookup), else the line at the playhead. */
  _defaultCueIndex() {
    const cues = this.media.cues;
    if (!cues.length) return -1;
    if (this.hover && Date.now() - this.hover.at < MP_HOVER_TTL && cues[this.hover.i]) return this.hover.i;
    const video = this.adapter.getVideo();
    const t = video ? video.currentTime : 0;
    const active = MP.subs.activeAt(cues, t);
    if (active.length) return active[active.length - 1];
    return Math.max(0, MP.subs.cueAt(cues, t));
  }

  /** Select one whole line. */
  _selectCue(i, auto) {
    const c = this.media.cues[i];
    if (!c) return;
    this.sel = { s: i, so: 0, e: i, eo: c.text.length, auto };
    this._onSelChanged();
  }

  /** Turn a native text selection inside the transcript into the card selection. */
  _captureSelection() {
    const ns = window.getSelection();
    if (!ns || !ns.rangeCount || ns.isCollapsed) return;
    const range = ns.getRangeAt(0);
    if (!this.transcript.contains(range.commonAncestorContainer)) return;
    let first = -1;
    let last = -1;
    let so = 0;
    let eo = 0;
    for (let i = 0; i < this.rows.length; i++) {
      const tn = this.rows[i].lastChild.firstChild;
      if (!tn || !range.intersectsNode(tn)) continue;
      if (first < 0) { first = i; so = range.startContainer === tn ? range.startOffset : 0; }
      last = i;
      eo = range.endContainer === tn ? range.endOffset : tn.length;
    }
    if (first < 0) return;
    const cues = this.media.cues;
    if (last > first && eo === 0) { last--; eo = cues[last].text.length; }
    if (last > first && so >= cues[first].text.length) { first++; so = 0; }
    if (first === last && so >= eo) return;
    this.sel = { s: first, so, e: last, eo, auto: false };
    ns.removeAllRanges();
    this._onSelChanged();
  }

  /** Extend the selection by whole lines (dir -1 = previous, +1 = next). */
  _extend(dir) {
    if (!this.sel) return;
    const cues = this.media.cues;
    if (dir < 0 && this.sel.s > 0) { this.sel.s--; this.sel.so = 0; }
    if (dir > 0 && this.sel.e < cues.length - 1) { this.sel.e++; this.sel.eo = cues[this.sel.e].text.length; }
    this.sel.auto = false;
    this._onSelChanged();
  }

  /** Expand partial lines in the selection to whole lines. */
  _wholeLines() {
    if (!this.sel) return;
    this.sel.so = 0;
    this.sel.eo = this.media.cues[this.sel.e].text.length;
    this.sel.auto = false;
    this._onSelChanged();
  }

  /** The selected sentence text. Lines within a subtitle are space-separated; subtitles are joined with a
   * full-width space, matching the user's existing cards. */
  _sentenceText() {
    if (!this.sel) return '';
    const { s, so, e, eo } = this.sel;
    const parts = [];
    for (let i = s; i <= e; i++) {
      const t = this.media.cues[i].text;
      parts.push(t.slice(i === s ? so : 0, i === e ? eo : t.length).trim());
    }
    return parts.filter(Boolean).join('　');
  }

  /** Key identifying which lines are selected (recording covers whole lines). */
  _selKey() {
    return this.sel ? `${this.media.key}|${this.media.trackId}|${this.sel.s}-${this.sel.e}` : '';
  }

  /** Re-render everything that depends on the selection. */
  _onSelChanged() {
    this._renderSelHighlight();
    this._renderSentence();
    this._renderAudio();
    this._renderCard();
  }

  /** Paint the selection with the CSS Custom Highlight API and mark selected rows. */
  _renderSelHighlight() {
    for (const r of this.transcript.querySelectorAll('.mp-in-sel')) r.classList.remove('mp-in-sel');
    if (!this.sel || !this.rows.length) {
      if (window.CSS && CSS.highlights) CSS.highlights.delete('manapua-sel');
      return;
    }
    const hl = window.Highlight ? new Highlight() : null;
    for (let i = this.sel.s; i <= this.sel.e; i++) {
      const row = this.rows[i];
      if (!row) continue;
      row.classList.add('mp-in-sel');
      const tn = row.lastChild.firstChild;
      if (!hl || !tn) continue;
      const r = document.createRange();
      r.setStart(tn, i === this.sel.s ? this.sel.so : 0);
      r.setEnd(tn, i === this.sel.e ? this.sel.eo : tn.length);
      hl.add(r);
    }
    if (hl && CSS.highlights) CSS.highlights.set('manapua-sel', hl);
  }

  // ------------------------------------------------------------ Recording

  /**
   * Capture mode for this page: 'system' only on Netflix when it plays through Windows Media Foundation
   * (detected from its DRM, or after a silent tab recording), unless overridden in options. YouTube is always 'tab'.
   */
  captureMode() {
    if (this.adapter.name !== 'netflix') return 'tab';
    const pref = this.settings.netflixCapture;
    if (pref === 'tab' || pref === 'system') return pref;
    return (this.drm && this.drm.hardware) || this.forceSystem ? 'system' : 'tab';
  }

  /** Record the selected lines (whole lines) plus padding. Called directly from the Record click. */
  async record() {
    if (!this.sel) { this.toast('Select a sentence in the transcript first.', 'error'); return; }
    if (this.recording) return;
    const mode = this.captureMode();
    // getDisplayMedia needs the click's user gesture, so ask for the screen share before any await.
    let sharePromise = null;
    if (mode === 'system' && !MP.capture.systemLive()) {
      this.toast('Netflix needs system audio: choose "Entire screen" and turn on "Share system audio" (once per session).');
      sharePromise = MP.capture.requestSystem();
    }
    const cues = this.media.cues;
    const { s, e } = this.sel;
    const t0 = Math.max(0, cues[s].start - this.settings.padBefore);
    const t1 = cues[e].end + this.settings.padAfter;
    const selKey = this._selKey();
    if (this.rec && this.rec.editor) this.rec.editor.stop();
    this.recording = { progress: 0 };
    this._renderAudio();
    try {
      if (sharePromise) await sharePromise;
      const r = await MP.recordRange(this.adapter, t0, t1, (p) => {
        if (this.recording) { this.recording.progress = p; this._renderRecordingProgress(); }
      }, mode);
      const buffer = await MP.decodeAudio(r.bytes);
      if (MP.isSilent(buffer)) {
        if (this._onSilentRecording(mode)) {
          this.recording = null;
          this._renderAll();
          return;
        }
      }
      const spans = cues.slice(s, e + 1).map((c) => ({ start: c.start - r.mediaStart, end: c.end - r.mediaStart }));
      this._dropRecording();
      this.rec = { buffer, spans, selKey, canvas: MP.el('canvas', { className: 'mp-wave' }), editor: null };
      this.recording = null;
      this._renderAudio();
      this.rec.editor = new MP.AudioEditor({
        buffer, canvas: this.rec.canvas, subtitleSpans: spans, onChange: () => this._renderAudioTools(),
      });
      this._renderAudio();
      for (const w of r.warnings) this.toast(w);
    } catch (err) {
      this.recording = null;
      this._renderAudio();
      this.toast(err.message, 'error');
      if (/capture is off/i.test(err.message)) { this.armed = false; this._renderStatus(); }
    }
    this._renderCard();
  }

  /**
   * Handle a silent recording. On Netflix in auto mode, a silent tab recording means Media Foundation playback
   * that DRM detection missed: switch this session to system audio and return true (recording discarded).
   * Otherwise warn and return false (keep the recording).
   */
  _onSilentRecording(mode) {
    if (this.adapter.name === 'netflix' && mode === 'tab' && this.settings.netflixCapture === 'auto') {
      this.forceSystem = true;
      this.toast('That recording was silent: Netflix is using protected playback that tab capture can\'t hear. '
        + 'Click Record again and share your entire screen with "Share system audio" turned on.', 'error');
      return true;
    }
    this.toast(mode === 'system'
      ? 'The recording is silent. Make sure "Share system audio" was on (stop sharing in Chrome\'s bar, then Record again).'
      : 'The recording is silent. Is the video muted or the volume at zero?', 'error');
    return false;
  }

  /** Discard the current recording. */
  _dropRecording() {
    if (this.rec && this.rec.editor) this.rec.editor.stop();
    this.rec = null;
  }

  // ------------------------------------------------------------ Card target

  /** A note was added in the watched deck (presumably by Yomitan): target it and open the panel. */
  async onNewNote(noteId) {
    let info;
    try {
      info = await MP.anki.noteInfo(noteId);
    } catch (e) {
      this.toast(e.message, 'error');
      return;
    }
    if (!info) return;
    this.note = info;
    this.discardArmed = false;
    if ((!this.sel || this.sel.auto) && this.media.cues.length) {
      const i = this._defaultCueIndex();
      if (i >= 0) this._selectCue(i, true);
    }
    if (this.settings.autoOpenOnNewCard && !this.panelOpen && this.adapter.isWatchPage()) this.openPanel();
    this._renderCard();
    if (this.sel) this._scrollToRow(this.sel.s, 'center');
    this.toast(`New card: ${MP.anki.noteLabel(info)}`);
  }

  /** Target the most recently added note in the watched deck. */
  async useLastCard() {
    try {
      const id = await MP.anki.latestNoteId(this.settings.watchDeck, 7);
      if (!id) { this.toast(`No cards added to "${this.settings.watchDeck}" in the last 7 days.`, 'error'); return; }
      this.note = await MP.anki.noteInfo(id);
      this.discardArmed = false;
      this._renderCard();
    } catch (e) {
      this.toast(e.message, 'error');
    }
  }

  /** Delete the targeted note (two clicks to confirm). */
  async discardCard() {
    if (!this.note) return;
    if (!this.discardArmed) {
      this.discardArmed = true;
      this._renderCard();
      setTimeout(() => { if (this.discardArmed) { this.discardArmed = false; this._renderCard(); } }, 4000);
      return;
    }
    try {
      await MP.anki.deleteNote(this.note.noteId);
      this.toast(`Deleted card ${MP.anki.noteLabel(this.note)}`);
      this.note = null;
    } catch (e) {
      this.toast(e.message, 'error');
    }
    this.discardArmed = false;
    this._renderCard();
  }

  // ------------------------------------------------------------ Preview + apply

  /** Encode the edited clip and show the card preview. */
  async openPreview() {
    if (!this.note || !this.rec || !this.rec.editor) return;
    this.busy = 'Preparing preview…';
    this._renderCard();
    try {
      const fresh = await MP.anki.noteInfo(this.note.noteId);
      if (!fresh) { this.note = null; throw new Error('That card no longer exists in Anki.'); }
      this.note = fresh;
      this.rec.editor.stop();
      const mp3 = await this.rec.editor.exportMp3(this.settings.mp3Bitrate);
      this.preview = {
        mp3,
        mp3Buffer: await MP.decodeAudio(mp3),
        filename: `manapua_${Date.now()}.mp3`,
        sentence: this._sentenceText(),
        stop: null,
      };
      MP.anki.computeFields(fresh, this.settings, this.preview.sentence, this.preview.filename); // validate field names
      this.busy = ''; // clear before drawing, or the preview's Save button renders disabled with this text
      this._renderPreview();
    } catch (e) {
      this.preview = null;
      this.toast(e.message, 'error');
    }
    this.busy = '';
    this._renderCard();
  }

  /** Close the preview without saving. */
  _closePreview() {
    if (this.preview && this.preview.stop) this.preview.stop();
    this.preview = null;
    this.previewEl.hidden = true;
  }

  /** Write the sentence and clip to the note, then reset for the next card. */
  async approve() {
    const p = this.preview;
    if (!p || !this.note) return;
    this.busy = 'Saving to Anki…';
    this._renderPreview();
    try {
      await MP.anki.applyToNote(this.note.noteId, this.settings, p.sentence, p.filename, p.mp3);
      this.toast(`Saved to ${MP.anki.noteLabel(this.note)}`, 'ok');
      this._closePreview();
      this.note = null;
      this.sel = null;
      this._dropRecording();
      this.busy = '';
      this._renderAll();
      if (document.activeElement && this.root.contains(document.activeElement)) document.activeElement.blur();
    } catch (e) {
      this.busy = '';
      this._renderPreview();
      this.toast(e.message, 'error');
    }
  }

  /** Play a [sound:...] file from the preview: our new clip from memory, others from Anki's media folder. */
  async _playSound(filename) {
    const p = this.preview;
    if (!p) return;
    if (p.stop) p.stop();
    try {
      let buf;
      if (filename === p.filename) buf = p.mp3Buffer;
      else {
        p.cache = p.cache || {};
        buf = p.cache[filename] || (p.cache[filename] = await MP.decodeAudio(await MP.anki.mediaBytes(filename)));
      }
      p.stop = MP.playBuffer(buf);
    } catch (e) {
      this.toast(e.message, 'error');
    }
  }

  // ------------------------------------------------------------ Rendering

  /** Re-render every section. */
  _renderAll() {
    this._renderTrackSelect();
    this._renderStatus();
    this._renderTranscript();
    this._renderSentence();
    this._renderAudio();
    this._renderCard();
    this._updateNativeSubs();
    this.overlayToggle.checked = !!this.settings.overlayEnabled;
  }

  /** Populate the track dropdown. */
  _renderTrackSelect() {
    const tracks = this.media.tracks.filter((t) => t.usable);
    const opts = tracks.map((t) => MP.el('option', { value: t.id, text: t.label, selected: t.id === this.media.trackId }));
    if (!this.media.trackId) opts.unshift(MP.el('option', { value: '', text: tracks.length ? 'Choose subtitles…' : 'No subtitles', selected: true }));
    this.trackSelect.replaceChildren(...opts);
  }

  /** Connection / capture / subtitle status line. */
  _renderStatus() {
    const el = MP.el;
    const dot = (ok) => el('span', { className: `mp-dot ${ok ? 'mp-ok' : ok === null ? '' : 'mp-bad'}` });
    const m = this.media;
    const subs = m.status === 'ready' ? `${m.cues.length} lines` : m.status === 'loading' ? 'loading…' : m.status === 'error' ? 'no subtitles' : '—';
    let audio;
    if (this.captureMode() === 'system') {
      const live = MP.capture.systemLive();
      audio = el('span', {
        title: live ? 'Recording from system audio (Netflix plays outside Chrome\'s audio pipeline here)'
          : 'Netflix plays outside Chrome\'s audio pipeline here, so manapua records system audio. Record will ask you to share your screen.',
      }, [
        dot(live ? true : null),
        live ? 'System audio on' : 'System audio (on Record)',
        live ? el('button', { className: 'mp-link', text: 'stop', onclick: () => MP.capture.releaseSystem() }) : null,
      ]);
    } else {
      audio = el('span', { title: this.armed ? 'Tab audio capture is on' : 'Click the manapua toolbar icon or press Alt+K to turn on audio capture' },
        [dot(this.armed), this.armed ? 'Audio on' : 'Audio off (Alt+K)']);
    }
    this.statusEl.replaceChildren(
      el('span', { title: this.ankiError || 'Connected to AnkiConnect' }, [dot(this.ankiOk), this.ankiOk === false ? 'Anki offline' : 'Anki']),
      audio,
      el('span', {}, [dot(m.status === 'ready' ? true : m.status === 'error' ? false : null), `Subs: ${subs}`]),
    );
  }

  /** Sentence section: selected text and line controls. */
  _renderSentence() {
    const el = MP.el;
    const cues = this.media.cues;
    if (!this.sel || !cues.length) {
      this.sentenceSec.replaceChildren(
        el('div', { className: 'mp-sec-title', text: 'Sentence' }),
        el('div', { className: 'mp-hint', text: 'Drag-select text in the transcript (triple-click selects a line).' }),
      );
      return;
    }
    const { s, e } = this.sel;
    const lineInfo = s === e ? `line ${s + 1}` : `lines ${s + 1}–${e + 1}`;
    this.sentenceSec.replaceChildren(
      el('div', { className: 'mp-sec-title' }, [
        'Sentence',
        el('span', { className: 'mp-meta', text: `${lineInfo} · ${MP.fmtTime(cues[s].start, true)}–${MP.fmtTime(cues[e].end, true)}` }),
      ]),
      el('div', { className: 'mp-sentence', text: this._sentenceText() }),
      el('div', { className: 'mp-tools' }, [
        el('button', { text: '◀ + previous line', disabled: s === 0, onclick: () => this._extend(-1) }),
        el('button', { text: '+ next line ▶', disabled: e >= cues.length - 1, onclick: () => this._extend(1) }),
        el('button', { text: 'Whole lines', onclick: () => this._wholeLines() }),
      ]),
    );
  }

  /** Audio section: record button, progress, waveform editor. */
  _renderAudio() {
    const el = MP.el;
    const stale = this.rec && this.rec.selKey !== this._selKey();
    const children = [
      el('div', { className: 'mp-sec-title' }, [
        'Audio',
        this.rec && this.rec.editor ? el('span', { className: 'mp-meta', text: `${this.rec.editor.keptDuration().toFixed(1)}s` }) : null,
      ]),
    ];
    if (this.recording) {
      this.progressBar = el('div', { className: 'mp-progress-bar' });
      children.push(el('div', { className: 'mp-progress' }, [this.progressBar]), el('div', { className: 'mp-hint', text: 'Recording… (the video plays the clip in real time)' }));
    } else {
      children.push(el('div', { className: 'mp-tools' }, [
        el('button', {
          className: this.rec && !stale ? '' : 'mp-primary',
          text: this.rec ? '⏺ Re-record' : '⏺ Record',
          disabled: !this.sel,
          onclick: () => this.record(),
        }),
        this._audioHint(),
        MP.capture.systemLive() ? el('button', {
          text: '■ Stop screen sharing',
          title: 'End the system-audio screen share. The next Netflix recording will ask to share again.',
          onclick: () => {
            MP.capture.releaseSystem();
            this.toast('Screen sharing stopped.');
          },
        }) : null,
      ]));
      if (stale) children.push(el('div', { className: 'mp-warn', text: 'The selected lines changed since this recording. Re-record to match.' }));
      if (this.rec) {
        children.push(this.rec.canvas);
        this.audioToolsEl = el('div', { className: 'mp-tools' });
        children.push(this.audioToolsEl, el('div', {
          className: 'mp-hint',
          text: 'Click the waveform to play from that point, drag to select. Yellow = subtitle timing, hatched = cut.',
        }));
      }
    }
    this.audioSec.replaceChildren(...children);
    if (this.rec && this.rec.editor) {
      this._renderAudioTools();
      this.rec.editor.draw();
    }
  }

  /** Hint next to the Record button about what recording will need, or null. */
  _audioHint() {
    if (this.captureMode() === 'system') {
      return MP.capture.systemLive() ? null
        : MP.el('span', { className: 'mp-hint', text: 'Will ask to share your screen (pick "Entire screen" + "Share system audio").' });
    }
    return this.armed ? null : MP.el('span', { className: 'mp-hint', text: 'Audio capture is off: press Alt+K first.' });
  }

  /** Editor toolbar (enabled state depends on the waveform selection). */
  _renderAudioTools() {
    if (!this.rec || !this.rec.editor || !this.audioToolsEl) return;
    const ed = this.rec.editor;
    const el = MP.el;
    const hasSel = !!ed.sel;
    this.audioToolsEl.replaceChildren(
      el('button', { text: '▶ Play', title: 'Play the edited clip', onclick: () => ed.play() }),
      el('button', { text: '■', title: 'Stop', onclick: () => ed.stop() }),
      el('button', { text: '▶ Selection', disabled: !hasSel, onclick: () => ed.play({ selectionOnly: true }) }),
      el('button', { text: '✂ Cut', title: 'Remove the selected part', disabled: !hasSel, onclick: () => ed.cutSelection() }),
      el('button', { text: 'Keep only', title: 'Remove everything outside the selection', disabled: !hasSel, onclick: () => ed.trimToSelection() }),
      el('button', { text: 'Fit to subs', title: 'Trim the padding down to the subtitle timing', onclick: () => ed.fitToSubtitles() }),
      el('button', { text: '↶ Undo', disabled: !ed.history.length, onclick: () => ed.undo() }),
      el('button', { text: 'Reset', disabled: !ed.removed.length, onclick: () => ed.resetEdits() }),
    );
    const meta = this.audioSec.querySelector('.mp-meta');
    if (meta) meta.textContent = `${ed.keptDuration().toFixed(1)}s`;
  }

  /** Update the recording progress bar width. */
  _renderRecordingProgress() {
    if (this.progressBar && this.recording) this.progressBar.style.width = `${Math.round(this.recording.progress * 100)}%`;
  }

  /** Card section: target note, discard, preview button. */
  _renderCard() {
    const el = MP.el;
    const children = [el('div', { className: 'mp-sec-title' }, [
      'Card',
      el('button', { className: 'mp-link', text: 'Use last added card', onclick: () => this.useLastCard() }),
    ])];
    if (this.note) {
      children.push(el('div', { className: 'mp-note' }, [
        el('span', { className: 'mp-note-label', text: MP.anki.noteLabel(this.note) }),
        el('button', {
          className: this.discardArmed ? 'mp-danger' : '',
          text: this.discardArmed ? 'Click again to delete' : 'Discard card',
          title: 'Delete this card from Anki',
          onclick: () => this.discardCard(),
        }),
      ]));
    } else {
      children.push(el('div', { className: 'mp-hint', text: 'Shift+hover a word, then click ＋ in Yomitan. manapua picks up the new card automatically.' }));
    }
    const ready = this.note && this.rec && this.rec.editor && this.sel && !this.recording;
    children.push(el('div', { className: 'mp-tools' }, [
      el('button', { className: 'mp-primary', text: this.busy || 'Preview card →', disabled: !ready || !!this.busy, onclick: () => this.openPreview() }),
    ]));
    this.cardSec.replaceChildren(...children);
  }

  /** Preview layer: every field with the new values; the sentence stays editable. */
  _renderPreview() {
    const p = this.preview;
    if (!p || !this.note) { this.previewEl.hidden = true; return; }
    const el = MP.el;
    let computed;
    try {
      computed = MP.anki.computeFields(this.note, this.settings, p.sentence, p.filename).all;
    } catch (e) {
      this.toast(e.message, 'error');
      return;
    }
    const fieldEls = Object.entries(computed).map(([name, value]) => {
      let body;
      if (name === this.settings.sentenceField) {
        body = el('textarea', {
          className: 'mp-sentence-edit',
          value: p.sentence,
          rows: 3,
          oninput: (e) => { p.sentence = e.target.value; },
        });
      } else {
        body = el('div', { className: 'mp-field-body' });
        const parts = value.split(/(\[sound:[^\]]+\])/);
        for (const part of parts) {
          const m = /^\[sound:([^\]]+)\]$/.exec(part);
          if (m) {
            const isNew = m[1] === p.filename;
            body.append(el('button', {
              className: `mp-sound${isNew ? ' mp-sound-new' : ''}`,
              text: isNew ? '▶ new sentence clip' : `▶ ${m[1].length > 28 ? `${m[1].slice(0, 25)}…` : m[1]}`,
              title: m[1],
              onclick: () => this._playSound(m[1]),
            }));
          } else if (part.trim()) {
            body.append(MP.sanitizeHtml(part));
          }
        }
        if (!value.trim()) body.append(el('span', { className: 'mp-empty-field', text: '(empty)' }));
      }
      return el('div', { className: 'mp-field' }, [el('div', { className: 'mp-field-name', text: name }), body]);
    });
    this.previewEl.replaceChildren(
      el('div', { className: 'mp-preview-head' }, [
        el('span', { text: `Preview: ${MP.anki.noteLabel(this.note)}` }),
        el('span', { className: 'mp-meta', text: `${this.note.modelName}` }),
      ]),
      el('div', { className: 'mp-fields' }, fieldEls),
      el('div', { className: 'mp-tools mp-preview-actions' }, [
        el('button', { text: '← Back', onclick: () => this._closePreview() }),
        el('button', { className: 'mp-primary', text: this.busy || '✓ Save to card', disabled: !!this.busy, onclick: () => this.approve() }),
      ]),
    );
    this.previewEl.hidden = false;
  }

  /** Show a short message. kind: 'info' | 'error' | 'ok'. */
  toast(message, kind = 'info') {
    this.toastEl.textContent = message;
    this.toastEl.className = `mp-toast mp-toast-${kind}`;
    this.toastEl.hidden = false;
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => { this.toastEl.hidden = true; }, kind === 'error' ? 7000 : 3500);
  }

  /** Update Anki connectivity indicator. */
  setAnkiStatus(ok, error) {
    if (this.ankiOk === ok && this.ankiError === (error || '')) return;
    this.ankiOk = ok;
    this.ankiError = error || '';
    this._renderStatus();
  }

  /** Apply changed settings. */
  onSettingsChanged(settings) {
    this.settings = settings;
    this._lastOverlayKey = null;
    this._lastPosKey = null;
    this._renderAll();
  }
};
