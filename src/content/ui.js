/* manapua UI: subtitle overlay (Yomitan-scannable), the on-video "Mine" button, and the 3-step mining popup:
 *   1. select the sentence (iOS-style handles) -> isolate it and make the card with Yomitan
 *   2. record and edit the audio
 *   3. preview the card fields and save */
/* global MP, CSS, Highlight */
'use strict';

const MP_HOVER_TTL = 120000; // a Shift-hovered overlay line counts as "the word's line" for 2 minutes
const MP_FAB_IDLE = 2500; // fallback only: hide the Mine button this long after the cursor stops moving
const MP_OVERLAY_KEY = 'manapua.overlayOn'; // this tab's 字 switch, in the page's sessionStorage (per tab)
/** The three user-facing steps and which internal steps belong to each. */
const MP_STAGES = [
  { label: 'Sentence', steps: ['select', 'card'] },
  { label: 'Audio', steps: ['record', 'edit'] },
  { label: 'Card', steps: ['preview'] },
];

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

/** How long ago a time (ms since the epoch, e.g. an Anki note id) was, in words: "5 minutes ago". */
function mpAgo(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  const [n, unit] = s < 3600 ? [s / 60, 'minute'] : s < 86400 ? [s / 3600, 'hour'] : [s / 86400, 'day'];
  const k = Math.floor(n);
  return `${k} ${unit}${k === 1 ? '' : 's'} ago`;
}

/** Compare two transcript positions {i, o}: negative if a is before b. */
function mpCmp(a, b) {
  return a.i - b.i || a.o - b.o;
}

MP.App = class App {
  /** Build the UI for a site adapter with the given settings. */
  constructor(adapter, settings) {
    this.adapter = adapter;
    this.settings = settings;
    // The 字 switch is per tab: this tab's own choice (kept across reloads), else the last choice made anywhere.
    let saved = null;
    try { saved = sessionStorage.getItem(MP_OVERLAY_KEY); } catch (e) { /* storage blocked */ }
    this.overlayOn = saved === null ? settings.overlayEnabled !== false : saved === '1';
    this.media = { key: null, title: '', tracks: [], trackId: null, cues: [], status: 'idle', error: '' };
    this.open = false;
    this.step = 'select';
    this.sel = null; // { s, so, e, eo }: start cue/offset, end cue/offset (end exclusive)
    this.hover = null;
    this.note = null;
    this.noteSource = null; // 'new': Yomitan made it during this session; 'existing': the last card, picked by the user
    this.noteWarning = null; // for an existing card that already has a sentence/clip
    this.lastCardError = null; // why the last card couldn't be used
    this.rec = null;
    this.recording = null;
    this.preview = null;
    this.saved = null;
    this.busy = '';
    this.dialog = null;
    this.armed = false;
    this.drm = null; // Netflix DRM in use, from the page script ({ keySystem, robustness, hardware })
    this.forceSystem = false; // set after a silent Netflix tab recording
    this.ankiOk = null;
    this.ankiError = '';
    this.rows = [];
    this.lastMove = 0;
    this.drag = null;

    MP.capture.onChange = () => { if (this.open) this._render(); };
    MP.capture.getVideo = () => this.adapter.getVideo();
    this.watcher = new MP.anki.Watcher({
      getSettings: () => this.settings,
      shouldPoll: () => !document.hidden && this.open && this.step === 'card',
      onNewNote: (id) => this.onNewNote(id),
      onStatus: (ok, err) => this.setAnkiStatus(ok, err),
    });
    this.watcher.start();

    this._buildDom();
    this._bindGlobal();
    this._tick = this._tick.bind(this);
    requestAnimationFrame(this._tick);
  }

  // ============================================================ DOM skeleton

  /** Create the static DOM: overlay, Mine button, popup shell, transcript with selection handles, toast. */
  _buildDom() {
    const el = MP.el;
    // The caption "window": holds the cue boxes (static backgrounds) and clips the text scrolling inside them.
    this.ovWindow = el('div', { className: 'mp-ov-window' });
    this.overlay = el('div', { id: 'mp-overlay' }, [this.ovWindow]);
    if (this.adapter.subtitleFont) this.overlay.style.fontFamily = this.adapter.subtitleFont; // the site's caption font
    this.fab = el('button', { id: 'mp-fab', title: 'Mine this sentence (Alt+K)', onclick: () => this.openModal() }, [
      el('span', { className: 'mp-fab-plus', text: '+' }), 'Mine',
    ]);
    this.subsToggle = el('button', { id: 'mp-subs-toggle', text: '字', onclick: () => this.toggleOverlay() });
    // Subtitle track picker: a button showing the track's language, opening a menu of every track.
    this.trackBtn = el('button', { id: 'mp-track-btn', onclick: () => this._toggleTrackMenu() });
    this.trackMenu = el('div', { id: 'mp-track-menu', hidden: true });
    this.trackWrap = el('div', { className: 'mp-track-wrap' }, [this.trackMenu, this.trackBtn]);
    this.fabBar = el('div', { id: 'mp-fab-bar' }, [this.trackWrap, this.subsToggle, this.fab]);
    // Don't let clicks move keyboard focus onto these buttons: focus stays on the player, so Space keeps
    // playing/pausing the video instead of pressing the button again.
    this.fabBar.addEventListener('mousedown', (e) => e.preventDefault());
    // Clicking anywhere outside the track menu closes it.
    document.addEventListener('pointerdown', (e) => {
      if (this.trackMenuOpen && !this.trackWrap.contains(e.target)) this._toggleTrackMenu(false);
    }, true);
    this._renderSubsToggle();

    this.stepper = el('div', { className: 'mp-stepper' });
    this.sharePill = el('div', { className: 'mp-share-pill', hidden: true });
    this.body = el('div', { className: 'mp-body' });
    this.footer = el('div', { className: 'mp-footer' });
    this.dialogEl = el('div', { className: 'mp-dialog-wrap', hidden: true });
    this.modal = el('div', { className: 'mp-modal', tabIndex: -1 }, [
      el('div', { className: 'mp-top' }, [
        el('button', { className: 'mp-icon-btn', title: 'Close (Esc)', text: '✕', onclick: () => this.requestClose() }),
        this.stepper,
        this.sharePill,
        el('button', { className: 'mp-icon-btn', title: 'Settings', text: '⚙', onclick: () => MP.bg('open-options').catch(() => {}) }),
      ]),
      this.body,
      this.footer,
      this.dialogEl,
    ]);
    this.backdrop = el('div', { id: 'mp-backdrop', hidden: true }, [this.modal]);

    // Transcript for step 1, kept across renders so its scroll position survives.
    this.lines = el('div', { className: 'mp-lines' });
    this.hStart = this._makeHandle('start');
    this.hEnd = this._makeHandle('end');
    this.transcript = el('div', { className: 'mp-transcript' }, [this.lines, this.hStart, this.hEnd]);
    // Block native text selection here (the handles are the selection). Done with selectstart rather than
    // CSS user-select:none, so caret hit-testing (ours and Yomitan's) still works on this text.
    this.transcript.addEventListener('selectstart', (e) => e.preventDefault());
    this.lines.addEventListener('click', (e) => {
      const row = e.target.closest('.mp-row');
      if (!row || (this._justDragged && Date.now() - this._justDragged < 300)) return;
      this._selectCue(+row.dataset.cue);
    });

    this.toastEl = el('div', { className: 'mp-toast', hidden: true });
    // Subtitles and the Mine bar sit in their own layer, mounted inside the site's player when the adapter
    // names one (YouTube), so they scroll with the page natively; otherwise it stays in #mp-root.
    this.layer = el('div', { id: 'mp-layer' }, [this.overlay, this.fabBar]);
    this.root = el('div', { id: 'mp-root' }, [this.layer, this.backdrop, this.toastEl]);
    document.body.append(this.root);
    this._applyEnabled();
  }

  /**
   * The toolbar popup's On/Off switch: off hides everything Manapua adds to the page. Also applies the
   * subtitle background settings (on/off and opacity).
   */
  _applyEnabled() {
    this.root.style.display = this.settings.enabled ? '' : 'none';
    this.layer.style.display = this.settings.enabled ? '' : 'none'; // may live inside the player, outside root
    let pct = Math.max(0, Math.min(100, Number(this.settings.overlayBackgroundOpacity)));
    if (!Number.isFinite(pct)) pct = 60;
    const hasBg = this.settings.overlayBackground !== false && pct > 0;
    this.overlay.style.setProperty('--mp-ov-bg', hasBg ? `rgba(0, 0, 0, ${pct / 100})` : 'transparent');
    // Text gets a drop shadow only when there's no background box behind it to keep it readable.
    this.overlay.classList.toggle('mp-ov-has-bg', hasBg);
  }

  /** Global listeners: event isolation from the player, cursor tracking, fullscreen, overlay hover. */
  _bindGlobal() {
    // Keep keys/clicks inside manapua from reaching Netflix/YouTube's shortcuts and play/pause handlers.
    for (const type of ['keydown', 'keyup', 'keypress', 'click', 'dblclick', 'mouseup', 'pointerup', 'wheel']) {
      this.root.addEventListener(type, (e) => e.stopPropagation());
    }
    // The video layer may live inside the player, outside #mp-root: isolate it too (also presses, so the
    // player doesn't treat a click on Mine as a click on the video).
    for (const type of ['keydown', 'keyup', 'keypress', 'click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'wheel']) {
      this.layer.addEventListener(type, (e) => e.stopPropagation());
    }
    // While the popup is open, handle our shortcuts and keep the player's (space, arrows, f…) from firing.
    // Called from early.js's window capture listener, which runs before the site's own key listeners.
    // Modifier keys pass through so Yomitan's Shift scanning keeps working; typing in our fields still works
    // because stopping propagation doesn't block the default action.
    globalThis.manapuaKeyHandler = (e) => {
      if (!this.open || !this.settings.enabled) return;
      // Releases (keyup/keypress) only need hiding from the site; Manapua acts on keydown.
      if (e.type !== 'keydown') {
        if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) e.stopImmediatePropagation();
        // Space is a Manapua shortcut on the Record/Edit pages: don't let its release click a focused button.
        if (e.key === ' ' && (this.step === 'record' || this.step === 'edit') && !this._isTyping(e)) e.preventDefault();
        return;
      }
      if (e.key === 'Escape') { e.stopImmediatePropagation(); this._onEscape(); return; }
      if (this._recordShortcut(e) || this._audioShortcut(e)) { e.preventDefault(); e.stopImmediatePropagation(); return; }
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
      e.stopImmediatePropagation();
    };
    document.addEventListener('mousemove', () => { this.lastMove = Date.now(); }, { passive: true, capture: true });
    document.addEventListener('fullscreenchange', () => this._reparent());
    window.addEventListener('resize', () => { if (this.open && this.step === 'select') this._renderSelection(); });
    // Remember the line hovered with a modifier held (Yomitan scanning): Shift by default, but users can
    // rebind Yomitan's scan key, so Ctrl, Alt and Meta count too.
    this.overlay.addEventListener('mousemove', (e) => {
      if (!(e.shiftKey || e.ctrlKey || e.altKey || e.metaKey)) return;
      const host = e.target.closest && e.target.closest('[data-cue]');
      if (host) this.hover = { i: +host.dataset.cue, at: Date.now() };
    });
  }

  /** True if the key event is aimed at a text field (so keys type instead of acting as shortcuts). */
  _isTyping(e) {
    const t = e.target;
    return !!(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable));
  }

  /**
   * Record-page shortcut: Space starts the recording (same as the red button). While recording, or when the
   * button is disabled (tab audio not turned on yet), Space is swallowed and does nothing. Returns true if handled.
   */
  _recordShortcut(e) {
    if (this.step !== 'record' || this.dialog || e.key !== ' ' || e.ctrlKey || e.metaKey || e.altKey) return false;
    if (this._isTyping(e)) return false;
    if (e.repeat || this.recording) return true;
    if (this.captureMode() === 'tab' && !this.armed) return true;
    this.record();
    return true;
  }

  /**
   * Audio-step shortcuts: Space plays/pauses, Ctrl+Z undoes, Ctrl+Shift+Z or Ctrl+Y redoes (Cmd on Mac),
   * Delete/Backspace cuts the selected part, +/- zoom, 0 shows the whole clip.
   * Returns true if the key was handled.
   */
  _audioShortcut(e) {
    if (this.step !== 'edit' || this.dialog || !this.rec || !this.rec.editor || this.recording) return false;
    if (this._isTyping(e)) return false;
    const ed = this.rec.editor;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (e.key === ' ' && !mod && !e.altKey) {
      if (ed.playing) ed.stop(); else ed.play();
      if (document.activeElement && this.root.contains(document.activeElement)) document.activeElement.blur();
      return true;
    }
    if (mod && !e.altKey && key === 'z') {
      if (e.shiftKey) ed.redo(); else ed.undo();
      return true;
    }
    if (mod && !e.altKey && !e.shiftKey && key === 'y') {
      ed.redo();
      return true;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && !mod && !e.altKey && ed.sel) {
      ed.cutSelection();
      return true;
    }
    if (!mod && !e.altKey && (e.key === '+' || e.key === '=')) { ed.zoomBy(0.5); return true; }
    if (!mod && !e.altKey && (e.key === '-' || e.key === '_')) { ed.zoomBy(2); return true; }
    if (!mod && !e.altKey && e.key === '0') { ed.zoomToFit(); return true; }
    return false;
  }

  /** Move the root into the fullscreen element (only it and its descendants are visible in fullscreen). */
  _reparent() {
    const fs = document.fullscreenElement;
    const host = fs && fs !== document.documentElement && fs.tagName !== 'VIDEO' ? fs : document.body;
    if (this.root.parentElement !== host) host.append(this.root);
  }

  /** Escape closes the dialog, or asks to close the popup. */
  _onEscape() {
    if (this.dialog) { this.dialog = null; this._renderDialog(); } else this.requestClose();
  }

  // ============================================================ Open / close

  /** Open the popup at step 1 with the current line selected, pausing the video. */
  openModal() {
    if (this.open) return;
    this.open = true;
    this.backdrop.hidden = false;
    this.root.classList.add('mp-is-open');
    this.layer.classList.add('mp-is-open');
    this.adapter.pause().catch(() => {});
    this._resetFlow();
    this._selectDefault();
    this.step = 'select';
    this._render();
    requestAnimationFrame(() => this._scrollToSel());
    if (this.captureMode() === 'tab') this.refreshCaptureStatus();
  }

  /**
   * Close, asking first if a card was created but not finished. Only for cards made during this session: an
   * existing card the user picked was there before, so Manapua never offers to delete it.
   */
  requestClose() {
    if (this.note && this.noteSource === 'new' && this.step !== 'done') {
      this.dialog = 'close';
      this._renderDialog();
    } else {
      this.closeModal();
    }
  }

  /** Close the popup (the flow restarts next time it opens). */
  closeModal() {
    this.open = false;
    this._focusedStep = null;
    this.backdrop.hidden = true;
    this.root.classList.remove('mp-is-open');
    this.layer.classList.remove('mp-is-open');
    this.dialog = null;
    this._renderDialog();
    if (this.rec && this.rec.editor) this.rec.editor.stop();
    if (this.preview && this.preview.stop) this.preview.stop();
    if (window.CSS && CSS.highlights) CSS.highlights.delete('manapua-sel');
    if (document.activeElement && this.root.contains(document.activeElement)) document.activeElement.blur();
  }

  /** Clear everything about the current card attempt. */
  _resetFlow() {
    this.note = null;
    this.noteSource = null;
    this.noteWarning = null;
    this.lastCardError = null;
    this._dropRecording();
    if (this.preview && this.preview.stop) this.preview.stop();
    this.preview = null;
    this.saved = null;
    this.dialog = null;
    this.busy = '';
    this.sel = null;
    this.sentenceEdit = null;
    this.range = null;
    this.timeline = null;
  }

  /** Alt+K: opens the popup; pressing again closes it (unless it just turned on tab capture). */
  onActionClicked({ armed, wasArmed, armError }) {
    if (armed) this.armed = true;
    if (!this.settings.enabled) return;
    if (armError) this.toast(`Couldn't start audio capture: ${armError}`, 'error');
    const justArmed = armed && !wasArmed;
    if (!this.open) this.openModal();
    else if (!justArmed) this.requestClose();
    else this._render();
  }

  /** The toolbar popup turned on tab audio capture for this tab. */
  onCaptureArmed() {
    this.armed = true;
    if (this.open) this._render();
  }

  /** Ask the service worker whether this tab's audio is being captured. */
  async refreshCaptureStatus() {
    try {
      this.armed = !!(await MP.bg('capture-status')).armed;
    } catch (e) {
      this.armed = false;
    }
    if (this.open) this._render();
  }

  // ============================================================ Media / tracks

  /** Called periodically: detect a new title/episode, DRM mode, and load subtitles. */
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
      if (this.open) this._render();
    }
    if (info.mediaKey !== this.media.key) {
      this._resetMedia(info);
    } else if (JSON.stringify(info.tracks.map((t) => t.id)) !== JSON.stringify(this.media.tracks.map((t) => t.id))) {
      this.media.tracks = info.tracks;
      if (this.open && this.step === 'select') this._renderFooter();
    }
    // Auto-pick a track until one has been chosen (the track list can arrive after the title does).
    if (this.media.trackId || !info.tracks.length) return;
    const track = this._pickTrack(info.tracks);
    if (track) {
      await this.loadTrack(track.id);
      return;
    }
    // _pickTrack falls back to any readable track, so getting here means none of the tracks can be read.
    const imageOnly = info.tracks.some((t) => t.isImageBased);
    const error = imageOnly
      ? 'This title\'s subtitles are images, which can\'t be read as text.'
      : 'This title has no subtitles Manapua can read.';
    if (this.media.error !== error) {
      this.media.status = 'error';
      this.media.error = error;
      if (this.open) this._render();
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
    this.hover = null;
    if (this.open) this.closeModal();
    this._resetFlow();
  }

  /**
   * Choose the track to load automatically:
   * 1. the configured language, preferring (non-)CC per settings and human-made over auto-generated;
   * 2. otherwise the site's own default (YouTube's default caption track / the track Netflix has selected);
   * 3. otherwise human-made over auto-generated, then the first in the list.
   */
  _pickTrack(tracks) {
    const usable = tracks.filter((t) => t.usable);
    const lang = this.settings.subtitleLanguage.toLowerCase();
    const cands = usable.filter((t) => t.language === lang || t.language.startsWith(`${lang}-`));
    const score = (t) => (t.isCC === this.settings.preferClosedCaptions ? 0 : 1) + (t.isAuto ? 2 : 0);
    cands.sort((a, b) => score(a) - score(b));
    if (cands.length) return cands[0];
    const fallback = (t) => (t.isDefault ? 0 : 2) + (t.isAuto ? 1 : 0);
    return usable.slice().sort((a, b) => fallback(a) - fallback(b))[0] || null; // stable sort keeps list order
  }

  /** Load a subtitle track by id. */
  async loadTrack(id) {
    const track = this.media.tracks.find((t) => t.id === id);
    if (!track) return;
    const key = this.media.key;
    this.media.trackId = id;
    this.media.status = 'loading';
    this.media.error = '';
    if (this.open) this._render();
    try {
      const cues = await this.adapter.loadTrack(track);
      if (this.media.key !== key) return;
      this.media.cues = cues;
      // Cue indices now refer to the new track: clear the overlay so it redraws from scratch (in place, even
      // while paused) instead of keeping lines whose index happens to match an old one.
      this.ovWindow.replaceChildren();
      this._lastOverlayKey = null;
      this.hover = null;
      this.media.status = cues.length ? 'ready' : 'error';
      this.media.error = cues.length ? '' : 'That track has no text lines.';
    } catch (e) {
      if (this.media.key !== key) return;
      this.media.status = 'error';
      this.media.error = e.message;
    }
    if (this.open) {
      this._resetFlow();
      this.step = 'select';
      this._selectDefault();
      this._render();
      requestAnimationFrame(() => this._scrollToSel());
    }
  }

  /**
   * Turn Manapua's subtitle overlay on/off in this tab only (other tabs keep theirs). The site's own subtitles
   * are never touched: they're the user's to turn on or off. Also saved as the starting state for later tabs.
   */
  toggleOverlay() {
    const on = !this.overlayOn;
    this.overlayOn = on;
    try { sessionStorage.setItem(MP_OVERLAY_KEY, on ? '1' : '0'); } catch (e) { /* storage blocked */ }
    MP.saveSetting({ overlayEnabled: on }); // other tabs ignore this; it's only their default when they start
    this._lastOverlayKey = null;
    this._renderSubsToggle();
  }

  /** Reflect this tab's overlay state on the toggle button. */
  _renderSubsToggle() {
    const on = this.overlayOn;
    this.subsToggle.classList.toggle('mp-off', !on);
    this.subsToggle.title = on ? 'Hide Manapua subtitles' : 'Show Manapua subtitles';
  }

  /** Open or close (or force with `open`) the subtitle track menu on the video. */
  _toggleTrackMenu(open = !this.trackMenuOpen) {
    this.trackMenuOpen = open;
    this.trackMenu.hidden = !open;
    if (open) this._renderTrackMenu();
  }

  /** Language button label: the current track's language code (e.g. JA, EN), or CC when none is loaded. */
  _renderTrackBtn() {
    const m = this.media;
    const track = m.tracks.find((t) => t.id === m.trackId);
    this.trackBtn.textContent = track ? (track.language.split('-')[0] || '?').toUpperCase().slice(0, 3) : 'CC';
    this.trackBtn.classList.toggle('mp-none', !track);
    this.trackBtn.title = track
      ? `Subtitles: ${track.label}. Click to choose another track.`
      : m.tracks.length ? 'No subtitles loaded. Click to choose a track.' : 'This video has no subtitle tracks.';
    if (this.trackMenuOpen) this._renderTrackMenu();
  }

  /** The list of every subtitle track; picking one loads it for this video. */
  _renderTrackMenu() {
    const el = MP.el;
    const m = this.media;
    // Readable tracks, plus image-only ones (shown greyed out); Netflix's "Off"/forced tracks are left out.
    const items = m.tracks.filter((t) => t.usable || t.isImageBased).map((t) => {
      const current = t.id === m.trackId;
      return el('button', {
        className: `mp-track-item${current ? ' mp-current' : ''}`,
        disabled: !t.usable,
        onclick: () => {
          this._toggleTrackMenu(false);
          if (!this.overlayOn) this.toggleOverlay(); // picking a track means "show me these"
          if (!current) this.loadTrack(t.id);
        },
      }, [
        el('span', { className: 'mp-track-check', text: current ? '✓' : '' }),
        el('span', { text: t.usable ? t.label : `${t.label} (image, can't be read)` }),
      ]);
    });
    this.trackMenu.replaceChildren(
      el('div', { className: 'mp-track-head', text: 'Subtitles' }),
      ...(items.length ? items : [el('div', { className: 'mp-track-empty', text: 'This video has no subtitle tracks.' })]),
    );
  }


  // ============================================================ Per-frame: overlay + Mine button

  /**
   * Whether the player's own controls are showing, and the top of its progress bar. Polled at most every
   * 100 ms. Before the controls have ever been detected on this page (unknown markup), falls back to a
   * cursor-idle timer.
   */
  _controls() {
    const now = Date.now();
    if (this._ctrlCache && now - this._ctrlCache.at < 100) return this._ctrlCache;
    const c = this.adapter.controls();
    if (c.found) this._controlsSeen = true;
    const visible = this._controlsSeen ? c.visible : now - this.lastMove < MP_FAB_IDLE;
    // Also keep how far the controls sit above the video's bottom: unlike `top` (viewport y), that stays
    // right while the page scrolls between polls.
    const v = this.adapter.getVideo();
    const vb = v ? v.getBoundingClientRect().bottom : null;
    const up = visible && c.top !== null && v ? vb - c.top : null;
    // The Mine button's own clearance: the same as `up` unless the site has buttons above its progress bar.
    const fabUp = up !== null && c.fabTop != null ? vb - c.fabTop : up;
    // Things the Mine button must move left of, as distances from the player box's right/bottom edges.
    const box = (this.adapter.playerEl && this.adapter.playerEl()) || v;
    const pb = visible && c.fabAvoid && box ? box.getBoundingClientRect() : null;
    const fabAvoid = pb ? c.fabAvoid.map((a) => ({ right: pb.right - a.left, top: pb.bottom - a.top, bottom: pb.bottom - a.bottom })) : [];
    this._ctrlCache = { at: now, visible, top: visible ? c.top : null, up, fabUp, fabAvoid };
    return this._ctrlCache;
  }

  /** Animation loop: overlay subtitles and the Mine button. */
  _tick() {
    requestAnimationFrame(this._tick);
    const video = this.adapter.getVideo();
    const onPage = !!video && this.adapter.isWatchPage();
    const controls = onPage ? this._controls() : { visible: false, top: null };

    // Stay visible while the track menu is open, even if the player hides its controls meanwhile.
    const showFab = onPage && !this.open && (controls.visible || !!this.trackMenuOpen);
    if (showFab !== this._fabShown) {
      this._fabShown = showFab;
      this.fabBar.classList.toggle('mp-visible', showFab);
      if (!showFab && this.trackMenuOpen) this._toggleTrackMenu(false);
    }
    const trackSig = `${this.media.key}|${this.media.trackId}|${this.media.tracks.map((t) => t.id).join(',')}`;
    if (trackSig !== this._trackSig) {
      this._trackSig = trackSig;
      this._renderTrackBtn();
    }

    const cues = this.media.cues;
    if (!onPage || !cues.length || this.open || !this.overlayOn) {
      if (this._lastOverlayKey !== '') { this.ovWindow.replaceChildren(); this._lastOverlayKey = ''; }
    } else {
      const active = MP.subs.visibleAt(cues, video.currentTime);
      const key = active.join(',');
      if (key !== this._lastOverlayKey) {
        this._lastOverlayKey = key;
        this._renderOverlayCues(active, cues);
      }
    }
    if (onPage) this._positionOnVideo(video, controls);
  }

  /**
   * Show the given cues in the caption window. When a line stays on screen (rolling captions), animate it
   * like YouTube: the dark boxes stay put and only the text scrolls up inside the window, which clips it, so
   * the new line rises in from the bottom edge and the old top line leaves through the top edge. With nothing
   * in common (a seek, a fresh line), the swap is instant.
   */
  _renderOverlayCues(active, cues) {
    const win = this._applyLang(this.ovWindow);
    const textOf = (n) => n.querySelector('.mp-ov-text');
    const old = new Map([...win.querySelectorAll(':scope > .mp-ov-cue[data-cue]')].map((n) => [+n.dataset.cue, n]));
    const animate = active.some((i) => old.has(i)) && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!animate) {
      win.replaceChildren(...active.map((i) => this._overlayCueEl(i, cues)));
      return;
    }
    // Where each line's text is now (mid-scroll positions included, so a quick second scroll stays smooth).
    const before = new Map();
    for (const [i, n] of old) before.set(i, textOf(n).getBoundingClientRect());
    const leaving = [...old].filter(([i]) => !active.includes(i));
    for (const [, n] of leaving) n.remove();
    const nodes = active.map((i) => old.get(i) || this._overlayCueEl(i, cues));
    win.append(...nodes);
    for (const n of nodes) textOf(n).getAnimations().forEach((a) => a.cancel());

    const ms = 300;
    const easing = 'cubic-bezier(0.4, 0, 0.2, 1)'; // gentle ease-in-out: starts and settles softly
    // One scroll distance for all text: how far the first kept line moved. Kept, new and departing text all
    // travel exactly that far on the same curve, so it scrolls as one piece.
    const anchor = nodes.find((n) => before.has(+n.dataset.cue));
    const shift = before.get(+anchor.dataset.cue).top - textOf(anchor).getBoundingClientRect().top;
    if (Math.abs(shift) < 0.5) return;
    for (const n of nodes) {
      textOf(n).animate([{ transform: `translateY(${shift}px)` }, { transform: 'none' }], { duration: ms, easing });
    }
    // Departing text (no box): left at its old spot and scrolled up out through the window's top edge.
    const winRect = win.getBoundingClientRect();
    for (const [i, n] of leaving) {
      const r = before.get(i);
      const t = textOf(n);
      t.getAnimations().forEach((a) => a.cancel());
      t.classList.add('mp-ov-ghost');
      Object.assign(t.style, { left: `${r.left - winRect.left}px`, top: `${r.top - winRect.top}px`, width: `${r.width}px` });
      win.append(t);
      t.animate([{ transform: 'none' }, { transform: `translateY(${-shift}px)` }], { duration: ms, easing })
        .onfinish = () => t.remove();
    }
  }

  /**
   * One overlay cue: a box (the static dark background, tagged with the cue index for Shift-hover and mining)
   * around a text block that scrolls.
   */
  _overlayCueEl(i, cues) {
    return MP.el('div', { className: 'mp-ov-cue', 'data-cue': i }, [
      MP.el('div', { className: 'mp-ov-text' }, cues[i].lines.map((line) => MP.el('div', { className: 'mp-ov-line', text: line }))),
    ]);
  }

  /**
   * Place the overlay near the bottom of the video (lifted above the player's progress bar while the
   * controls are showing, like the site's own subtitles) and the Mine button at the video's lower right.
   */
  _positionOnVideo(video, controls) {
    // Mount the layer in the site's player if there is one (YouTube), so it scrolls with the page.
    const playerEl = this.adapter.playerEl && this.adapter.playerEl();
    const inPlayer = !!(playerEl && playerEl.isConnected && playerEl.getBoundingClientRect().width);
    const host = inPlayer ? playerEl : this.root;
    if (this.layer.parentElement !== host) {
      host.append(this.layer);
      this.layer.classList.toggle('mp-in-player', inPlayer);
    }
    // Everything below is relative to the layer's box, so it doesn't change while the page scrolls.
    const L = this.layer.getBoundingClientRect();
    const r = video.getBoundingClientRect();
    const pr = inPlayer ? playerEl.getBoundingClientRect() : r; // the player box (wider than a portrait video)
    const fontPx = Math.max(16, r.height * 0.048 * (this.settings.overlayScale || 1));
    let bottom = Math.max(0, L.bottom - r.bottom + r.height * (this.adapter.subsBottom ?? 0.09));
    if (controls.visible && controls.up != null) {
      const ctrlTop = r.bottom - controls.up;
      bottom = Math.max(bottom, L.bottom - ctrlTop + r.height * 0.03);
      // Remembered so the Mine button doesn't jump while the controls fade out.
      this._ctrlGap = pr.bottom - (r.bottom - (controls.fabUp ?? controls.up));
      this._fabAvoid = controls.fabAvoid || [];
    }
    // The Mine button goes in the player's corner, just above the progress bar (and any buttons over it).
    let fabBottom = Math.max(12, L.bottom - pr.bottom + pr.height * 0.2);
    if (this.adapter.fabAboveControls && this._ctrlGap != null && this._ctrlGap > 0 && this._ctrlGap < pr.height) {
      fabBottom = Math.max(12, L.bottom - pr.bottom + this._ctrlGap + 14);
    }
    let fabRight = Math.max(12, L.right - pr.right + 28);
    // Move left of anything at the same height (YouTube's channel watermark).
    if (this._fabAvoid && this._fabAvoid.length) {
      const fabH = this.fabBar.offsetHeight || 40;
      const lift = fabBottom - (L.bottom - pr.bottom); // the button's bottom, measured up from the player's bottom
      for (const a of this._fabAvoid) {
        if (a.bottom < lift + fabH && a.top > lift) fabRight = Math.max(fabRight, L.right - pr.right + a.right + 12);
      }
    }
    // Subtitles span the player's width too (YouTube's own captions do), not just a portrait video's.
    const left = Math.max(0, pr.left - L.left);
    const width = Math.max(100, pr.right - L.left - left);
    const k = [left, width, fontPx, bottom, fabBottom, fabRight].map(Math.round).join('|');
    if (k === this._lastPosKey) return;
    this._lastPosKey = k;
    const s = this.overlay.style;
    s.left = `${Math.round(left)}px`;
    s.width = `${Math.round(width)}px`;
    s.bottom = `${Math.round(bottom)}px`;
    s.fontSize = `${fontPx}px`;
    const f = this.fabBar.style;
    f.right = `${Math.round(fabRight)}px`;
    f.bottom = `${Math.round(fabBottom)}px`;
  }

  // ============================================================ Selection (step 1)

  /** Select the line the user most likely means: last Shift-hovered overlay line, else the line at the playhead. */
  _selectDefault() {
    const cues = this.media.cues;
    if (!cues.length) { this.sel = null; return; }
    let i;
    if (this.hover && Date.now() - this.hover.at < MP_HOVER_TTL && cues[this.hover.i]) i = this.hover.i;
    else {
      const video = this.adapter.getVideo();
      const t = video ? video.currentTime : 0;
      const active = MP.subs.activeAt(cues, t);
      i = active.length ? active[active.length - 1] : Math.max(0, MP.subs.cueAt(cues, t));
    }
    this.sel = { s: i, so: 0, e: i, eo: cues[i].text.length };
  }

  /** Select one whole line. */
  _selectCue(i) {
    const c = this.media.cues[i];
    if (!c) return;
    this.sel = { s: i, so: 0, e: i, eo: c.text.length };
    this._renderSelection();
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
    return parts.filter(Boolean).join(this._cueJoiner());
  }

  /**
   * Tag an element showing subtitle text with the track's language and direction, so Chrome uses the right
   * fonts (Chinese vs Japanese glyphs, Korean) and lays Arabic/Hebrew out right to left. Returns the element.
   */
  _applyLang(node) {
    const track = this.media.tracks.find((t) => t.id === this.media.trackId);
    const lang = (track && track.language) || '';
    if (lang) node.lang = lang; else node.removeAttribute('lang');
    if (MP.subs.isRtl(lang)) node.dir = 'rtl'; else node.removeAttribute('dir');
    return node;
  }

  /**
   * What goes between subtitle lines in a multi-line sentence: a full-width space for Japanese and Chinese
   * (scripts written without spaces), a normal space for every other language.
   */
  _cueJoiner() {
    const track = this.media.tracks.find((t) => t.id === this.media.trackId);
    const lang = ((track && track.language) || this.settings.subtitleLanguage || '').toLowerCase().split('-')[0];
    return lang === 'ja' || lang === 'zh' ? '　' : ' ';
  }

  /** Exact selection signature (lines and character offsets), used to tie a manual sentence edit to it. */
  _selSig() {
    return this.sel ? `${this.media.trackId}|${this.sel.s}:${this.sel.so}-${this.sel.e}:${this.sel.eo}` : '';
  }

  /** The sentence that goes on the card: the user's edit if they made one for this selection, else the transcript text. */
  _finalSentence() {
    if (this.sentenceEdit && this.sentenceEdit.sig === this._selSig()) return this.sentenceEdit.text;
    return this._sentenceText();
  }

  /** The editable isolated-sentence bubble on the "make the card" step (one element, kept across renders). */
  _bubble() {
    if (!this.bubbleEl) {
      const b = MP.el('div', { className: 'mp-bubble', contentEditable: 'plaintext-only', spellcheck: false, title: 'Click to edit the transcription' });
      b.addEventListener('input', () => {
        this.sentenceEdit = { sig: this._selSig(), text: b.textContent.replace(/\s*\n\s*/g, ' ') };
      });
      b.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); b.blur(); }
      });
      this.bubbleEl = b;
    }
    if (document.activeElement !== this.bubbleEl) this.bubbleEl.textContent = this._finalSentence();
    return this._applyLang(this.bubbleEl);
  }

  /** Key identifying which lines are selected (recording covers whole lines). */
  _selKey() {
    return this.sel ? `${this.media.key}|${this.media.trackId}|${this.sel.s}-${this.sel.e}` : '';
  }

  /** Build the transcript rows if the cues changed. */
  _renderLines() {
    const cues = this.media.cues;
    if (this._renderedCues === cues) return;
    this._renderedCues = cues;
    this.rows = cues.map((c, i) => MP.el('div', { className: 'mp-row', 'data-cue': i }, [
      MP.el('span', { className: 'mp-text', 'data-cue': i, text: c.text }),
    ]));
    this.lines.replaceChildren(...this.rows);
    this._applyLang(this.lines);
  }

  /** Text node of a transcript row. */
  _textNode(i) {
    const row = this.rows[i];
    return row && row.firstChild.firstChild;
  }

  /** Client rect of the selection edge: left edge of the first selected char, or right edge of the last. */
  _edgeRect(which) {
    const { s, so, e, eo } = this.sel;
    const r = document.createRange();
    if (which === 'start') {
      const tn = this._textNode(s);
      r.setStart(tn, so);
      r.setEnd(tn, Math.min(so + 1, tn.length));
      return r.getClientRects()[0] || r.getBoundingClientRect();
    }
    const tn = this._textNode(e);
    r.setStart(tn, Math.max(0, eo - 1));
    r.setEnd(tn, eo);
    const rects = r.getClientRects();
    return rects[rects.length - 1] || r.getBoundingClientRect();
  }

  /** Paint the selection (CSS Custom Highlight API) and position the two handles. */
  _renderSelection() {
    const visible = this.open && this.step === 'select' && this.sel && this.rows.length && this.transcript.isConnected;
    this.hStart.hidden = !visible;
    this.hEnd.hidden = !visible;
    if (!visible) {
      if (window.CSS && CSS.highlights) CSS.highlights.delete('manapua-sel');
      return;
    }
    if (window.Highlight && CSS.highlights) {
      const hl = new Highlight();
      for (let i = this.sel.s; i <= this.sel.e; i++) {
        const tn = this._textNode(i);
        if (!tn) continue;
        const r = document.createRange();
        r.setStart(tn, i === this.sel.s ? this.sel.so : 0);
        r.setEnd(tn, i === this.sel.e ? this.sel.eo : tn.length);
        hl.add(r);
      }
      CSS.highlights.set('manapua-sel', hl);
    }
    const t = this.transcript;
    const tr = t.getBoundingClientRect();
    for (const which of ['start', 'end']) {
      const rect = this._edgeRect(which);
      const h = which === 'start' ? this.hStart : this.hEnd;
      const x = (which === 'start' ? rect.left : rect.right) - tr.left + t.scrollLeft;
      h.style.left = `${x}px`;
      h.style.top = `${rect.top - tr.top + t.scrollTop}px`;
      h.style.height = `${rect.height}px`;
    }
  }

  /** Create a draggable selection handle (bar + round knob). */
  _makeHandle(which) {
    const knob = MP.el('div', { className: 'mp-handle-knob' });
    const handle = MP.el('div', { className: `mp-handle mp-handle-${which}`, hidden: true }, [
      MP.el('div', { className: 'mp-handle-bar' }), knob,
    ]);
    knob.addEventListener('pointerdown', (e) => {
      if (!this.sel) return;
      e.preventDefault();
      knob.setPointerCapture(e.pointerId);
      const rect = this._edgeRect(which);
      const ax = which === 'start' ? rect.left + 1 : rect.right - 1;
      const ay = rect.top + rect.height / 2;
      this.drag = { which, dx: ax - e.clientX, dy: ay - e.clientY, x: e.clientX, y: e.clientY };
      handle.classList.add('mp-dragging');
      this._dragLoop();
    });
    knob.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      this.drag.x = e.clientX;
      this.drag.y = e.clientY;
      this._dragUpdate();
    });
    const end = () => {
      if (!this.drag) return;
      this.drag = null;
      handle.classList.remove('mp-dragging');
      this._justDragged = Date.now();
      this._renderSelection();
    };
    knob.addEventListener('pointerup', end);
    knob.addEventListener('pointercancel', end);
    return handle;
  }

  /** The transcript text span vertically nearest a client y (binary search over rows). */
  _spanNearY(y) {
    const rows = this.rows;
    if (!rows.length) return null;
    let lo = 0;
    let hi = rows.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (rows[mid].getBoundingClientRect().bottom < y) lo = mid + 1; else hi = mid;
    }
    const dist = (i) => {
      const r = rows[i].getBoundingClientRect();
      return y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    };
    const i = lo > 0 && dist(lo - 1) < dist(lo) ? lo - 1 : lo;
    return rows[i].firstChild;
  }

  /**
   * Transcript position {i, o} (caret between characters) for a drag point, or null.
   * Vertical position is resolved to a visual text line first, with hysteresis: the handle stays on its
   * current line until the pointer is clearly over another one. That avoids flicker when the pointer sits
   * in the gap between two lines.
   */
  _caretAt(x, y, which) {
    const tr = this.transcript.getBoundingClientRect();
    const lr = this.lines.getBoundingClientRect();
    y = Math.min(Math.max(y, tr.top + 2), tr.bottom - 2);
    x = Math.min(Math.max(x, lr.left + 1), lr.right - 1);

    const cur = this._edgeRect(which);
    const slack = cur.height * 0.75;
    let lineY;
    if (y >= cur.top - slack && y <= cur.bottom + slack) {
      lineY = cur.top + cur.height / 2;
    } else {
      const span = this._spanNearY(y);
      if (!span) return null;
      let best = null;
      let bestDist = Infinity;
      for (const r of span.getClientRects()) { // one rect per wrapped visual line
        const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        if (d < bestDist) { bestDist = d; best = r; }
      }
      if (!best) return null;
      lineY = best.top + best.height / 2;
    }

    const r = document.caretRangeFromPoint(x, lineY);
    if (r && r.startContainer.nodeType === Node.TEXT_NODE) {
      const span = r.startContainer.parentElement;
      if (span && span.classList.contains('mp-text') && this.lines.contains(span)) {
        return { i: +span.dataset.cue, o: r.startOffset };
      }
    }
    const span = this._spanNearY(lineY);
    if (!span) return null;
    const sr = span.getBoundingClientRect();
    return { i: +span.dataset.cue, o: x < sr.left + sr.width / 2 ? 0 : span.textContent.length };
  }

  /** Move the dragged handle to the caret under the (offset) pointer, keeping start before end. */
  _dragUpdate() {
    const d = this.drag;
    const pos = this._caretAt(d.x + d.dx, d.y + d.dy, d.which);
    if (!pos) return;
    const cues = this.media.cues;
    const len = (i) => cues[i].text.length;
    if (d.which === 'start') {
      if (pos.o >= len(pos.i) && pos.i < cues.length - 1) { pos.i++; pos.o = 0; }
      if (mpCmp(pos, { i: this.sel.e, o: this.sel.eo }) >= 0) return;
      this.sel.s = pos.i;
      this.sel.so = pos.o;
    } else {
      if (pos.o <= 0 && pos.i > 0) { pos.i--; pos.o = len(pos.i); }
      if (mpCmp(pos, { i: this.sel.s, o: this.sel.so }) <= 0) return;
      this.sel.e = pos.i;
      this.sel.eo = pos.o;
    }
    this._renderSelection();
  }

  /** While dragging near the top/bottom edge, auto-scroll the transcript. */
  _dragLoop() {
    if (!this.drag) return;
    const tr = this.transcript.getBoundingClientRect();
    const y = this.drag.y + this.drag.dy;
    let v = 0;
    if (y < tr.top + 40) v = -Math.ceil((tr.top + 40 - y) / 5);
    else if (y > tr.bottom - 40) v = Math.ceil((y - tr.bottom + 40) / 5);
    if (v) {
      this.transcript.scrollTop += Math.max(-30, Math.min(30, v));
      this._dragUpdate();
    }
    requestAnimationFrame(() => this._dragLoop());
  }

  /** Scroll the transcript so the selection is centred. */
  _scrollToSel() {
    if (!this.sel || !this.rows[this.sel.s] || !this.transcript.isConnected) return;
    const t = this.transcript;
    const row = this.rows[this.sel.s];
    const offset = row.getBoundingClientRect().top - t.getBoundingClientRect().top + t.scrollTop;
    t.scrollTop = Math.max(0, offset - t.clientHeight / 2 + row.offsetHeight / 2);
    this._renderSelection();
  }

  /** Confirm the selection and move on to making the card. */
  _confirmSentence() {
    if (!this.sel) return;
    this.step = 'card';
    if (!this.note) this.watcher.reset();
    this._render();
  }

  // ============================================================ Card (step 1b)

  /** A note was added in the watched deck while on the card step: target it (it replaces a picked last card). */
  async onNewNote(noteId) {
    if (!this.open || this.step !== 'card') return;
    try {
      const info = await MP.anki.noteInfo(noteId);
      if (!info) return;
      this.note = info;
      this.noteSource = 'new';
      this.noteWarning = null;
      this.lastCardError = null;
      this._render();
    } catch (e) {
      this.toast(e.message, 'error');
    }
  }

  /**
   * Target the newest card in the watched deck instead of waiting for a new one. Refused, with the reason
   * shown, if its note type lacks the sentence or audio field.
   */
  async useLastCard() {
    if (this.busy) return;
    this.busy = 'lastcard';
    this.lastCardError = null;
    this._render();
    const deck = this.settings.watchDeck;
    try {
      const id = await MP.anki.newestNoteId(deck);
      const info = id ? await MP.anki.noteInfo(id) : null;
      if (!info) {
        this.lastCardError = deck ? `There are no cards in "${deck}" yet.` : 'There are no cards in Anki yet.';
      } else {
        const { error, warning } = MP.anki.checkExistingNote(info, this.settings);
        if (error) {
          this.lastCardError = `Your last card, ${MP.anki.noteLabel(info)}, can't be used. ${error}`;
        } else if (this.step === 'card' && !this.note) { // a new card may have arrived meanwhile; it wins
          this.note = info;
          this.noteSource = 'existing';
          this.noteWarning = warning;
        }
      }
    } catch (e) {
      this.lastCardError = e.message;
    }
    this.busy = '';
    this._render();
  }

  /** Drop the picked last card and go back to waiting for a new one. */
  _unpickLastCard() {
    this.note = null;
    this.noteSource = null;
    this.noteWarning = null;
    this.watcher.reset();
    this._render();
  }

  /** Update Anki connectivity. */
  setAnkiStatus(ok, error) {
    if (this.ankiOk === ok && this.ankiError === (error || '')) return;
    this.ankiOk = ok;
    this.ankiError = error || '';
    if (this.open && this.step === 'card') this._render();
  }

  // ============================================================ Audio (step 2)

  /**
   * Capture mode: YouTube records from the <video> element. Netflix uses system audio when it plays through
   * Windows Media Foundation (detected from its DRM, or after a silent tab recording), else tab capture,
   * unless overridden in options.
   */
  captureMode() {
    if (this.adapter.name !== 'netflix') return 'element';
    const pref = this.settings.netflixCapture;
    if (pref === 'tab' || pref === 'system') return pref;
    return (this.drm && this.drm.hardware) || this.forceSystem ? 'system' : 'tab';
  }

  /** Record the selected lines (whole lines) plus padding. Called directly from the Record click. */
  async record() {
    if (!this.sel || this.recording) return;
    const mode = this.captureMode();
    // getDisplayMedia needs the click's user gesture, so ask for the screen share before any await.
    let sharePromise = null;
    if (mode === 'system' && !MP.capture.systemLive()) {
      this.toast('Choose "Entire screen" and turn on "Share system audio" (once per session).');
      sharePromise = MP.capture.requestSystem();
    }
    const cues = this.media.cues;
    const { s, e } = this.sel;
    const { t0, t1 } = this._ensureRange();
    const selKey = this._selKey();
    if (this.rec && this.rec.editor) this.rec.editor.stop();
    this.recording = { progress: 0 };
    this._render();
    const tl = this.timeline;
    if (tl) tl.locked = true;
    try {
      if (sharePromise) await sharePromise;
      const r = await MP.recordRange(this.adapter, t0, t1, () => {
        // The red line on the timeline travels from the start handle to the end handle. It stays hidden
        // during the unrecorded lead-in before the start handle (playback starts early to warm up).
        const v = this.adapter.getVideo();
        if (this.recording && tl && v) tl.setPlayhead(v.currentTime >= t0 ? v.currentTime : null);
      }, mode);
      if (tl) { tl.locked = false; tl.setPlayhead(null); }
      const buffer = await MP.decodeAudio(r.bytes);
      if (MP.isSilent(buffer) && this._onSilentRecording(mode)) {
        this.recording = null;
        this._render();
        return;
      }
      MP.applyGain(buffer, r.gain); // match the player's volume (YouTube records before the volume is applied)
      const spans = cues.slice(s, e + 1).map((c) => ({ start: c.start - r.mediaStart, end: c.end - r.mediaStart }));
      this._dropRecording();
      const thumb = MP.el('div', { className: 'mp-wave-thumb' });
      const track = MP.el('div', { className: 'mp-wave-track', title: 'Drag to scroll' }, [thumb]);
      const zoomRow = MP.el('div', { className: 'mp-wave-zoom' }, [
        this._btn('−', 'white', () => this.rec && this.rec.editor && this.rec.editor.zoomBy(2), { title: 'Zoom out (-)', className: 'mp-zoom-btn' }),
        track,
        this._btn('+', 'white', () => this.rec && this.rec.editor && this.rec.editor.zoomBy(0.5), { title: 'Zoom in (+)', className: 'mp-zoom-btn' }),
      ]);
      this.rec = { buffer, spans, selKey, t0, t1, canvas: MP.el('canvas', { className: 'mp-wave' }), zoomRow, scrollbar: { track, thumb }, editor: null };
      this.recording = null;
      if (this.step === 'record') this.step = 'edit'; // a finished recording opens the Edit page
      this._render();
      this.rec.editor = new MP.AudioEditor({
        buffer,
        canvas: this.rec.canvas,
        scrollbar: this.rec.scrollbar,
        subtitleSpans: spans,
        onChange: () => this._renderAudioTools(),
        onPlayState: () => this._renderAudioTools(),
      });
      this._render();
      this._takeFocus();
      for (const w of r.warnings) this.toast(w);
    } catch (err) {
      if (tl) { tl.locked = false; tl.setPlayhead(null); }
      this.recording = null;
      this._render();
      this.toast(err.message, 'error');
      if (/capture is off/i.test(err.message)) { this.armed = false; this._render(); }
    }
  }

  /**
   * Handle a silent recording. On Netflix in auto mode, a silent tab recording means Media Foundation playback
   * that DRM detection missed: switch this session to system audio and return true (recording discarded).
   * Otherwise warn and return false (keep the recording).
   */
  _onSilentRecording(mode) {
    if (this.adapter.name === 'netflix' && mode === 'tab' && this.settings.netflixCapture === 'auto') {
      this.forceSystem = true;
      this.toast('That recording was silent because Netflix plays its audio outside Chrome here. '
        + 'Press Record again and share your entire screen with "Share system audio" on.', 'error');
      return true;
    }
    this.toast(mode === 'system'
      ? 'The recording is silent. Make sure "Share system audio" was on (stop sharing, then Record again).'
      : 'The recording is silent. Is the video muted?', 'error');
    return false;
  }

  /** Discard the current recording. */
  _dropRecording() {
    if (this.rec && this.rec.editor) this.rec.editor.stop();
    this.rec = null;
  }

  // ============================================================ Preview + save (step 3)

  /** Encode the edited clip and go to the preview step. */
  async openPreview({ skipAudio = false } = {}) {
    if (!this.note || this.busy) return;
    if (!skipAudio && (!this.rec || !this.rec.editor)) return;
    this.busy = skipAudio ? 'skipping' : 'preparing';
    this._renderFooter();
    try {
      const fresh = await MP.anki.noteInfo(this.note.noteId);
      if (!fresh) throw new Error('That card no longer exists in Anki. Go back and make it again.');
      this.note = fresh;
      if (this.rec && this.rec.editor) this.rec.editor.stop();
      if (skipAudio) {
        this.preview = { mp3: null, mp3Buffer: null, filename: null, sentence: this._finalSentence(), stop: null };
      } else {
        const mp3 = await this.rec.editor.exportMp3(this.settings.mp3Bitrate);
        this.preview = {
          mp3,
          mp3Buffer: await MP.decodeAudio(mp3),
          filename: `manapua_${Date.now()}.mp3`,
          sentence: this._finalSentence(),
          stop: null,
        };
      }
      MP.anki.computeFields(fresh, this.settings, this.preview.sentence, this.preview.filename); // validate field names
      this.step = 'preview';
    } catch (e) {
      this.preview = null;
      this.toast(e.message, 'error');
    }
    this.busy = '';
    this._render();
  }

  /** Write the sentence and clip to the note. */
  async save() {
    const p = this.preview;
    if (!p || !this.note || this.busy) return;
    this.busy = 'saving';
    this._renderFooter();
    try {
      await MP.anki.applyToNote(this.note.noteId, this.settings, p.sentence, p.filename, p.mp3);
      if (p.stop) p.stop();
      this.saved = { label: MP.anki.noteLabel(this.note) };
      this.step = 'done';
    } catch (e) {
      this.toast(e.message, 'error');
    }
    this.busy = '';
    this._render();
  }

  /** Play a [sound:...] file from the preview: the new clip from memory, others from Anki's media folder. */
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

  /** Delete the half-finished card and close. */
  async _deleteAndClose() {
    try {
      await MP.anki.deleteNote(this.note.noteId);
      this.toast(`Deleted the card for ${MP.anki.noteLabel(this.note)}.`);
    } catch (e) {
      this.toast(e.message, 'error');
      return;
    }
    this.note = null;
    this.closeModal();
  }

  // ============================================================ Rendering

  /** Small helpers for buttons. kind: 'green' | 'blue' | 'red' | 'white' | 'link'. */
  _btn(text, kind, onclick, { disabled = false, title = '', className = '' } = {}) {
    return MP.el('button', { className: `mp-btn mp-btn-${kind} ${className}`, text, onclick, disabled, title: title || undefined });
  }

  /** Step indicator: "1 Sentence — 2 Audio — 3 Card", with finished steps ticked. */
  _renderStepper() {
    const el = MP.el;
    const current = this.step === 'done' ? MP_STAGES.length : MP_STAGES.findIndex((s) => s.steps.includes(this.step));
    const items = [];
    MP_STAGES.forEach((stage, i) => {
      const state = i < current ? 'done' : i === current ? 'current' : 'todo';
      if (i > 0) items.push(el('div', { className: `mp-stepper-line${i <= current ? ' mp-filled' : ''}` }));
      items.push(el('div', { className: `mp-stepper-item mp-${state}` }, [
        el('span', { className: 'mp-stepper-num', text: state === 'done' ? '✓' : String(i + 1) }),
        el('span', { className: 'mp-stepper-label', text: stage.label }),
      ]));
    });
    this.stepper.replaceChildren(...items);
  }

  /** "Sharing screen · Stop" pill, shown whenever a system-audio share is running. */
  _renderSharePill() {
    const live = MP.capture.systemLive();
    this.sharePill.hidden = !live;
    if (live && !this.sharePill.firstChild) {
      this.sharePill.append(
        MP.el('span', { className: 'mp-share-dot' }),
        'Sharing screen',
        this._btn('Stop', 'link', () => { MP.capture.releaseSystem(); this.toast('Screen sharing stopped.'); }),
      );
    }
    if (!live) this.sharePill.replaceChildren();
  }

  /** Re-render the step indicator, current step body and footer. */
  _render() {
    if (!this.open) return;
    this._renderStepper();
    this._renderSharePill();
    const scroll = this.transcript.scrollTop;
    const renderers = {
      select: () => this._bodySelect(),
      card: () => this._bodyCard(),
      record: () => this._bodyRecord(),
      edit: () => this._bodyEdit(),
      preview: () => this._bodyPreview(),
      done: () => this._bodyDone(),
    };
    // Keep typing position in the editable sentence if a re-render happens while it's focused.
    const bubble = this.bubbleEl;
    let caret = null;
    if (bubble && document.activeElement === bubble) {
      const s = window.getSelection();
      caret = s && s.rangeCount ? s.getRangeAt(0).startOffset : null;
    }
    this.body.className = `mp-body mp-step-${this.step}`;
    this.body.replaceChildren(...renderers[this.step]());
    if (this.step === 'select') this.transcript.scrollTop = scroll;
    this._renderSelection();
    if (caret !== null && bubble.isConnected) {
      bubble.focus({ preventScroll: true });
      const tn = bubble.firstChild;
      if (tn) window.getSelection().collapse(tn, Math.min(caret, tn.length));
    }
    if (this.step === 'record' || this.step === 'edit') {
      if (this.timeline) this.timeline.draw();
      this._updateStale();
      if (this.rec && this.rec.editor) {
        this._renderAudioTools();
        this.rec.editor.draw();
      }
    }
    this._renderFooter();
    if (this.step !== this._focusedStep) {
      this._focusedStep = this.step;
      this._takeFocus();
    }
  }

  /**
   * Pull keyboard focus into the popup (it can be left in Yomitan's popup frame, on a removed button, or
   * outside the page after Chrome's screen-share picker), so shortcuts like Space work without a click.
   */
  _takeFocus() {
    const active = document.activeElement;
    if (active && this.modal.contains(active) && active !== document.body && active.isConnected
      && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || active.tagName === 'SELECT')) return;
    window.focus();
    this.modal.focus({ preventScroll: true });
  }

  /** Step heading. */
  _heading(title, sub) {
    return MP.el('div', { className: 'mp-heading' }, [
      MP.el('h2', { text: title }),
      sub ? MP.el('p', { text: sub }) : null,
    ]);
  }

  /** Step 1a body: transcript with handles, or a status message. */
  _bodySelect() {
    const m = this.media;
    if (!this.adapter.isWatchPage()) return [this._heading('Open a video first')];
    if (!m.cues.length) {
      const msg = m.status === 'loading' || m.status === 'idle' ? 'Loading subtitles…' : m.error || 'No subtitles yet.';
      return [this._heading('Select the sentence'), MP.el('div', { className: 'mp-empty', text: msg })];
    }
    this._renderLines();
    return [
      this._heading('Select the sentence', 'Drag the blue handles to adjust. Tap a line to select it.'),
      this.transcript,
    ];
  }

  /** Step 1b body: the isolated sentence and Yomitan instructions. */
  _bodyCard() {
    const el = MP.el;
    const existing = this.noteSource === 'existing';
    const parts = [
      this._heading(!this.note ? 'Now make the card' : existing ? 'Using your last card' : 'Card created!'),
      this._bubble(),
    ];
    if (this.note) {
      parts.push(el('div', { className: 'mp-success' }, [
        el('span', { className: 'mp-check', text: '✓' }),
        el('span', { className: 'mp-success-label', text: MP.anki.noteLabel(this.note) }),
        existing ? el('span', { className: 'mp-success-when', text: `added ${mpAgo(this.note.noteId)}` }) : null,
      ]));
      if (existing && this.noteWarning) parts.push(el('div', { className: 'mp-banner mp-banner-yellow', text: this.noteWarning }));
      if (existing) parts.push(this._btn('Make a new card instead', 'link', () => this._unpickLastCard()));
    } else {
      parts.push(el('ol', { className: 'mp-steps' }, [
        el('li', {}, ['Hold your Yomitan scan key (', el('kbd', { text: 'Shift' }), ' by default) and hover the word you want to learn.']),
        el('li', {}, ['Click ', el('kbd', { text: '＋' }), ' in the Yomitan popup.']),
      ]));
      if (this.ankiOk === false) {
        parts.push(el('div', { className: 'mp-banner mp-banner-red', text: `Can't reach Anki. Is it open? (${this.ankiError})` }));
      } else {
        parts.push(el('div', { className: 'mp-waiting' }, [
          el('span', { className: 'mp-dots' }, [el('i'), el('i'), el('i')]), 'Waiting for your card',
        ]));
        if (this.lastCardError) parts.push(el('div', { className: 'mp-banner mp-banner-red', text: this.lastCardError }));
        parts.push(this._btn(this.busy === 'lastcard' ? 'Looking for your last card…' : 'Use the last card I added instead', 'link',
          () => this.useLastCard(), { disabled: this.busy === 'lastcard', title: `The newest card in "${this.settings.watchDeck}"` }));
      }
    }
    return parts;
  }

  /** Default recording range: the selected lines' subtitle timing plus the configured padding. */
  _defaultRange() {
    const cues = this.media.cues;
    return {
      t0: Math.max(0, cues[this.sel.s].start - this.settings.padBefore),
      t1: cues[this.sel.e].end + this.settings.padAfter,
    };
  }

  /** The recording range for the current selection (reset to the default when the selected lines change). */
  _ensureRange() {
    const key = this._selKey();
    if (!this.range || this.range.key !== key) this.range = { ...this._defaultRange(), key };
    return this.range;
  }

  /** True if the recording no longer matches the selected lines or the start/end handles. */
  _recStale() {
    if (!this.rec) return false;
    const r = this._ensureRange();
    return this.rec.selKey !== this._selKey() || this.rec.t0 !== r.t0 || this.rec.t1 !== r.t1;
  }

  /** Refresh the bits that depend on staleness without re-rendering (so a handle drag isn't interrupted). */
  _updateStale() {
    if (this.staleEl) this.staleEl.hidden = !this._recStale();
    if (this.rangeLabel) {
      const r = this._ensureRange();
      this.rangeLabel.textContent = `Start ${MP.fmtTime(r.t0, true)}  ·  End ${MP.fmtTime(r.t1, true)}  ·  ${(r.t1 - r.t0).toFixed(1)}s`;
    }
    this._renderFooter();
  }

  /** The video-timeline strip with start/end handles (kept across renders for the current selection). */
  _timelineBlock() {
    const el = MP.el;
    const range = this._ensureRange();
    if (!this.timeline || this.timeline.key !== range.key) {
      const video = this.adapter.getVideo();
      const cues = this.media.cues;
      const duration = video && Number.isFinite(video.duration) && video.duration > 0
        ? video.duration : cues[cues.length - 1].end + 30;
      const canvas = el('canvas', { className: 'mp-timeline' });
      const thumb = el('div', { className: 'mp-wave-thumb' });
      const track = el('div', { className: 'mp-wave-track', title: 'Drag to scroll' }, [thumb]);
      this.timeline = new MP.Timeline({
        canvas,
        scrollbar: { track, thumb },
        cues,
        selected: [this.sel.s, this.sel.e],
        range,
        duration,
        onChange: (r) => { this.range.t0 = r.t0; this.range.t1 = r.t1; this._updateStale(); },
      });
      this.timeline.key = range.key;
      this.rangeLabel = el('span', { className: 'mp-range-label' });
      this.timelineEl = el('div', { className: 'mp-timeline-block' }, [
        canvas,
        el('div', { className: 'mp-wave-zoom' }, [
          this._btn('−', 'white', () => this.timeline.zoomBy(2), { title: 'Zoom out', className: 'mp-zoom-btn' }),
          track,
          this._btn('+', 'white', () => this.timeline.zoomBy(0.5), { title: 'Zoom in', className: 'mp-zoom-btn' }),
        ]),
        el('div', { className: 'mp-range-row' }, [
          this.rangeLabel,
          this._btn('Reset to subtitle timing', 'link', () => {
            if (this.recording) return;
            Object.assign(this.range, this._defaultRange());
            this.timeline.setRange(this.range);
            this._updateStale();
          }),
        ]),
      ]);
    }
    return this.timelineEl;
  }

  /** Step 2a body: start/end timeline and the record button. */
  _bodyRecord() {
    const el = MP.el;
    const parts = [
      this._heading('Record the audio', 'Drag the blue handles to change where the recording starts and ends.'),
      this._applyLang(el('div', { className: 'mp-sentence-small', text: this._finalSentence() })),
      this._timelineBlock(),
    ];
    const mode = this.captureMode();
    const blockedTab = mode === 'tab' && !this.armed;
    this.staleEl = null;
    if (this.recording) {
      parts.push(el('div', { className: 'mp-rec-live', text: '● Recording… the video is playing the clip' }));
      return parts;
    }
    parts.push(el('div', { className: 'mp-rec-area' }, [
      el('button', {
        className: 'mp-rec-btn', title: 'Record (Space)', disabled: blockedTab, onclick: () => this.record(),
      }, [el('span', { className: 'mp-rec-dot' })]),
      el('div', { className: 'mp-rec-caption', text: this.rec ? 'Record again (Space)' : 'Record (Space)' }),
    ]));
    if (blockedTab) {
      parts.push(el('div', { className: 'mp-banner mp-banner-blue' }, [
        'Press ', el('kbd', { text: 'Alt+K' }), ' (or click the Manapua icon in the toolbar) once so Manapua can hear this tab.',
      ]));
    } else if (mode === 'system' && !MP.capture.systemLive()) {
      parts.push(el('div', { className: 'mp-hint', text: 'Chrome will ask to share your screen: pick "Entire screen" and turn on "Share system audio".' }));
    }
    if (this.rec) {
      parts.push(el('div', { className: 'mp-hint', text: 'Recording again replaces your current clip and its edits. Continue keeps the current clip.' }));
    }
    return parts;
  }

  /** Step 2b body: waveform editor for the recorded clip. */
  _bodyEdit() {
    const el = MP.el;
    const parts = [
      this._heading('Edit the audio'),
      this._applyLang(el('div', { className: 'mp-sentence-small', text: this._finalSentence() })),
    ];
    if (!this.rec) return parts;
    this.staleEl = el('div', {
      className: 'mp-banner mp-banner-yellow',
      text: 'The sentence or the start/end changed since this recording. Re-record to apply it, or continue with this clip.',
      hidden: !this._recStale(),
    });
    this.audioToolsEl = el('div', { className: 'mp-tools' });
    parts.push(this.staleEl, this.rec.canvas, this.rec.zoomRow, this.audioToolsEl, el('div', {
      className: 'mp-hint',
      text: 'Click the waveform to move the playhead. Drag across it to select a part. Space plays and pauses. Ctrl+scroll (or pinch) zooms; scroll moves along.',
    }));
    return parts;
  }

  /** Leave the editor for the Record page (the user presses Record there to record again). */
  _goRecord() {
    if (this.rec && this.rec.editor) this.rec.editor.stop();
    this.step = 'record';
    this._render();
  }

  /** Editor buttons (enabled state depends on the waveform selection and playback). */
  _renderAudioTools() {
    if (!this.rec || !this.rec.editor || !this.audioToolsEl || this.step !== 'edit') return;
    const ed = this.rec.editor;
    const hasSel = !!ed.sel;
    this.audioToolsEl.replaceChildren(
      this._btn(ed.playing ? '❚❚ Pause' : '▶ Play', 'blue', () => (ed.playing ? ed.stop() : ed.play()), { title: 'Play / pause (Space)' }),
      this._btn('✂ Cut', 'white', () => ed.cutSelection(), { disabled: !hasSel, title: 'Remove the selected part (Delete)' }),
      this._btn('Keep only', 'white', () => ed.trimToSelection(), { disabled: !hasSel, title: 'Remove everything outside the selection' }),
      this._btn('Trim to sentence', 'white', () => ed.fitToSubtitles(), {
        disabled: !ed.canFitToSubtitles(),
        title: ed.canFitToSubtitles() ? 'Cut the padding down to the subtitle timing' : 'Already trimmed to the subtitle timing',
      }),
      this._btn('↶ Undo', 'white', () => ed.undo(), { disabled: !ed.history.length, title: 'Undo (Ctrl+Z)' }),
      this._btn('↷ Redo', 'white', () => ed.redo(), { disabled: !ed.future.length, title: 'Redo (Ctrl+Shift+Z)' }),
      this._btn('⏺ Re-record', 'white', () => this._goRecord(), { title: 'Back to the Record page' }),
      MP.el('span', { className: 'mp-duration', text: `${ed.keptDuration().toFixed(1)}s` }),
    );
  }

  /** Update the recording progress bar. */
  _renderRecordingProgress() {
    if (this.progressBar && this.recording) this.progressBar.style.width = `${Math.round(this.recording.progress * 100)}%`;
  }

  /** Step 3 body: every field with its new value; the sentence stays editable. */
  _bodyPreview() {
    const el = MP.el;
    const p = this.preview;
    let computed;
    try {
      computed = MP.anki.computeFields(this.note, this.settings, p.sentence, p.filename).all;
    } catch (e) {
      return [this._heading('Check your card'), el('div', { className: 'mp-banner mp-banner-red', text: e.message })];
    }
    const fields = Object.entries(computed).map(([name, value]) => {
      let body;
      if (name === this.settings.sentenceField) {
        body = this._applyLang(el('textarea', {
          className: 'mp-sentence-edit', value: p.sentence, rows: 2, oninput: (e) => { p.sentence = e.target.value; },
        }));
      } else {
        body = el('div', { className: 'mp-field-body' });
        for (const part of value.split(/(\[sound:[^\]]+\])/)) {
          const m = /^\[sound:([^\]]+)\]$/.exec(part);
          if (m) {
            const isNew = m[1] === p.filename;
            body.append(this._btn(isNew ? '▶ Sentence audio' : '▶ Word audio', isNew ? 'blue' : 'white', () => this._playSound(m[1]), {
              title: m[1], className: 'mp-sound',
            }));
          } else if (part.trim()) {
            body.append(MP.sanitizeHtml(part));
          }
        }
        if (!value.trim()) body.append(el('span', { className: 'mp-empty-field', text: 'empty' }));
      }
      return el('div', { className: 'mp-field' }, [el('div', { className: 'mp-field-name', text: name }), body]);
    });
    return [this._heading('Check your card'), el('div', { className: 'mp-fields' }, fields)];
  }

  /** Done screen. */
  _bodyDone() {
    const el = MP.el;
    return [el('div', { className: 'mp-done' }, [
      el('div', { className: 'mp-done-check', text: '✓' }),
      el('h2', { text: 'Card saved!' }),
      el('p', { text: this.saved ? this.saved.label : '' }),
    ])];
  }

  /** Footer buttons for the current step. */
  _renderFooter() {
    const el = MP.el;
    const left = [];
    const right = [];
    switch (this.step) {
      case 'select': {
        const tracks = this.media.tracks.filter((t) => t.usable);
        if (tracks.length) {
          const select = el('select', { className: 'mp-track', title: 'Subtitles', onchange: (e) => this.loadTrack(e.target.value) },
            tracks.map((t) => el('option', { value: t.id, text: t.label, selected: t.id === this.media.trackId })));
          if (!this.media.trackId) select.prepend(el('option', { value: '', text: 'Choose subtitles…', selected: true }));
          left.push(select);
        }
        right.push(this._btn('Confirm sentence', 'green', () => this._confirmSentence(), { disabled: !this.sel }));
        break;
      }
      case 'card':
        left.push(this._btn('Change sentence', 'white', () => { this.step = 'select'; this._render(); requestAnimationFrame(() => this._scrollToSel()); }));
        right.push(this._btn('Continue', 'green', () => { this.step = 'record'; this._render(); }, { disabled: !this.note }));
        break;
      case 'record':
        left.push(this._btn('Back', 'white', () => { this.step = 'card'; this._render(); }, { disabled: !!this.recording }));
        right.push(
          this._btn(this.busy === 'skipping' ? 'Skipping…' : 'Skip audio', 'white', () => this.openPreview({ skipAudio: true }), {
            disabled: !!this.recording || !!this.busy, title: 'Save the card without a sentence recording',
          }),
          this._btn('Continue', 'green', () => { this.step = 'edit'; this._render(); }, {
            disabled: !this.rec || !this.rec.editor || !!this.recording, title: 'Edit the current clip',
          }),
        );
        break;
      case 'edit': {
        // Still allowed after the start/end or sentence changed: the existing clip is used as-is.
        const ok = this.rec && this.rec.editor && !this.recording;
        left.push(this._btn('Back', 'white', () => this._goRecord()));
        right.push(this._btn(this.busy === 'preparing' ? 'Preparing…' : 'Continue', 'green', () => this.openPreview(), { disabled: !ok || !!this.busy }));
        break;
      }
      case 'preview':
        left.push(this._btn('Back', 'white', () => {
          if (this.preview && this.preview.stop) this.preview.stop();
          this.step = this.preview && this.preview.filename ? 'edit' : 'record'; // skipped audio -> back to Record
          this._render();
        }, { disabled: !!this.busy }));
        right.push(this._btn(this.busy === 'saving' ? 'Saving…' : 'Save card', 'green', () => this.save(), { disabled: !!this.busy }));
        break;
      case 'done':
        left.push(this._btn('Close', 'white', () => this.closeModal()));
        right.push(this._btn('Close', 'green', () => this.closeModal())); // the video stays paused
        break;
      default:
    }
    this.footer.replaceChildren(el('div', { className: 'mp-footer-left' }, left), el('div', { className: 'mp-footer-right' }, right));
  }

  /** The "keep or delete the card?" dialog shown when closing mid-way. */
  _renderDialog() {
    if (this.dialog !== 'close' || !this.note) {
      this.dialogEl.hidden = true;
      this.dialogEl.replaceChildren();
      return;
    }
    const el = MP.el;
    this.dialogEl.replaceChildren(el('div', { className: 'mp-dialog' }, [
      el('h3', { text: 'Keep the card?' }),
      el('p', { text: `The card for ${MP.anki.noteLabel(this.note)} is already in Anki, but it doesn't have your sentence or audio yet.` }),
      el('div', { className: 'mp-dialog-buttons' }, [
        this._btn('Delete card', 'red', () => this._deleteAndClose()),
        this._btn('Keep card', 'white', () => this.closeModal()),
      ]),
      this._btn('Go back', 'link', () => { this.dialog = null; this._renderDialog(); }),
    ]));
    this.dialogEl.hidden = false;
  }

  /** Show a short message. kind: 'info' | 'error' | 'ok'. */
  toast(message, kind = 'info') {
    this.toastEl.textContent = message;
    this.toastEl.className = `mp-toast mp-toast-${kind}`;
    this.toastEl.hidden = false;
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => { this.toastEl.hidden = true; }, kind === 'error' ? 7000 : 3500);
  }

  /** Apply changed settings. */
  onSettingsChanged(settings) {
    this.settings = settings;
    this._lastOverlayKey = null;
    this._lastPosKey = null;
    this._applyEnabled();
    this._renderSubsToggle();
    if (this.open) this._render();
  }
};
