/* Audio editor (waveform, trim, cut, playback of the edited clip) and MP3 export. */
/* global MP, lamejs */
'use strict';

const MP_FADE = 0.005; // seconds of fade at every edit boundary, to avoid clicks
const MP_MIN_SEG = 0.01;
const MP_MIN_VIEW = 0.08; // deepest zoom: 80 ms across the whole waveform

/** Mix an AudioBuffer down to a mono Float32Array. */
MP.mixToMono = function mixToMono(buffer) {
  const n = buffer.numberOfChannels;
  if (n === 1) return buffer.getChannelData(0).slice();
  const out = new Float32Array(buffer.length);
  for (let c = 0; c < n; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) out[i] += d[i] / n;
  }
  return out;
};

/** Scale a decoded recording's samples in place by `gain` (e.g. the player volume, 0–1). */
MP.applyGain = function applyGain(buffer, gain) {
  if (!Number.isFinite(gain) || gain <= 0 || Math.abs(gain - 1) < 1e-3) return;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const d = buffer.getChannelData(ch);
    for (let i = 0; i < d.length; i++) d[i] *= gain;
  }
};

/** True if a recording is (near) digital silence, e.g. tab capture of Media Foundation playback. */
MP.isSilent = function isSilent(buffer, threshold = 0.0005) {
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > threshold) return false;
  }
  return true;
};

/** Merge overlapping [a, b] intervals, clamped to [0, dur]. */
function mpMergeIntervals(list, dur) {
  const sorted = list
    .map(([a, b]) => [Math.max(0, Math.min(a, b)), Math.min(dur, Math.max(a, b))])
    .filter(([a, b]) => b - a > 0.001)
    .sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const iv of sorted) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1] + 0.001) last[1] = Math.max(last[1], iv[1]);
    else out.push(iv.slice());
  }
  return out;
}

MP.AudioEditor = class AudioEditor {
  /**
   * buffer: decoded recording. canvas: where to draw. subtitleSpans: [{start, end}] in recording time,
   * shown as guide bands. onChange: called after edits.
   */
  constructor({ buffer, canvas, scrollbar = null, subtitleSpans = [], onChange = () => {}, onPlayState = () => {} }) {
    this.onPlayState = onPlayState;
    this.buffer = buffer;
    this.mono = MP.mixToMono(buffer);
    this.dur = buffer.duration;
    this.canvas = canvas;
    this.scrollbar = scrollbar; // { track, thumb } elements, or null
    this.spans = subtitleSpans;
    this.onChange = onChange;
    this.removed = [];
    this.history = [];
    this.future = [];
    this.cursor = 0; // paused position (recording time)
    this.sel = null;
    this.playhead = null;
    this.sources = [];
    this.timeline = [];
    this.viewStart = 0; // visible window (zoom), in recording time
    this.viewLen = this.dur;
    let max = 0.01;
    for (let i = 0; i < this.mono.length; i++) max = Math.max(max, Math.abs(this.mono[i]));
    this._peakMax = max; // whole-clip peak, so zooming doesn't change the waveform's height
    this._peaksKey = '';
    this._bindPointer();
    this._bindWheel();
    this._bindScrollbar();
    this.draw();
  }

  /** Recording time (seconds) at a canvas-relative x in CSS pixels. */
  _timeAtX(x) {
    const w = this.canvas.clientWidth || 1;
    return Math.max(0, Math.min(this.dur, this.viewStart + (x / w) * this.viewLen));
  }

  /** Seconds per CSS pixel at the current zoom. */
  _secPerPx() {
    return this.viewLen / (this.canvas.clientWidth || 1);
  }

  /** True when zoomed in (not the whole clip visible). */
  get zoomed() {
    return this.viewLen < this.dur - 1e-6;
  }

  /** Set the visible window, clamped to the clip and to the zoom limits, and redraw. */
  _setView(start, len, redraw = true) {
    const minLen = Math.min(this.dur, MP_MIN_VIEW);
    len = Math.max(minLen, Math.min(this.dur, len));
    start = Math.max(0, Math.min(this.dur - len, start));
    this.viewStart = start;
    this.viewLen = len;
    if (redraw) this.requestDraw();
  }

  /**
   * Redraw on the next animation frame (at most once per frame). Pointer, wheel and scrollbar events only
   * update state and call this, so fast drags never queue up redraws and the view can't lag the cursor.
   */
  requestDraw() {
    if (this._drawRaf) return;
    this._drawRaf = requestAnimationFrame(() => {
      this._drawRaf = 0;
      this.draw();
    });
  }

  /** Zoom by a factor (<1 = in) keeping recording time t at the same screen position. */
  zoomAt(t, factor) {
    const len = this.viewLen * factor;
    this._setView(t - (t - this.viewStart) * (len / this.viewLen), len);
  }

  /**
   * Zoom by a factor on the playhead (the moving line while playing, the grey paused line otherwise). The
   * playhead keeps its screen position if it's visible; if it's off-screen, the view centres on it.
   */
  zoomBy(factor) {
    const anchor = this.playhead !== null ? this.playhead : this.cursor;
    if (anchor >= this.viewStart && anchor <= this.viewStart + this.viewLen) {
      this.zoomAt(anchor, factor);
    } else {
      const len = this.viewLen * factor;
      this._setView(anchor - len / 2, len);
    }
  }

  /** Show the whole clip. */
  zoomToFit() {
    this._setView(0, this.dur);
  }

  /** Move the visible window by dt seconds. */
  pan(dt) {
    if (this.zoomed) this._setView(this.viewStart + dt, this.viewLen);
  }

  /** Ctrl/Cmd+wheel (and trackpad pinch) zooms on the playhead; plain wheel scrolls when zoomed. */
  _bindWheel() {
    this.canvas.addEventListener('wheel', (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        this.zoomBy(Math.exp(e.deltaY * 0.0025));
      } else if (this.zoomed) {
        e.preventDefault();
        const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        this.pan(d * this._secPerPx());
      }
    }, { passive: false });
  }

  /** Scrollbar under the waveform: drag the thumb to scroll, click the track to jump there. */
  _bindScrollbar() {
    if (!this.scrollbar) return;
    const { track, thumb } = this.scrollbar;
    let drag = null;
    thumb.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      thumb.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, start: this.viewStart, w: track.clientWidth || 1 }; // measured once per drag
    });
    thumb.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dt = ((e.clientX - drag.x) / drag.w) * this.dur;
      this._setView(drag.start + dt, this.viewLen);
    });
    const end = () => { drag = null; };
    thumb.addEventListener('pointerup', end);
    thumb.addEventListener('pointercancel', end);
    track.addEventListener('pointerdown', (e) => {
      if (e.target !== track) return;
      const r = track.getBoundingClientRect();
      const t = ((e.clientX - r.left) / (r.width || 1)) * this.dur;
      this._setView(t - this.viewLen / 2, this.viewLen);
    });
  }

  /** Wire up drag-to-select and click-to-play on the canvas. */
  _bindPointer() {
    const c = this.canvas;
    let downX = null;
    let downT = 0;
    let dragging = false;
    let r = null; // canvas box, measured once per drag (no layout reads while dragging)
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      r = c.getBoundingClientRect();
      downX = e.clientX - r.left;
      downT = this._timeAtX(downX);
      dragging = false;
    });
    c.addEventListener('pointermove', (e) => {
      if (downX === null) return;
      const x = e.clientX - r.left;
      if (!dragging && Math.abs(x - downX) > 3) dragging = true;
      if (dragging) {
        // Dragging past the edge while zoomed scrolls the view along.
        if (this.zoomed && (x < 0 || x > r.width)) {
          const over = x < 0 ? x : x - r.width;
          this.pan(over * this._secPerPx() * 0.5);
        }
        const t = this._timeAtX(x);
        let [a, b] = [Math.min(downT, t), Math.max(downT, t)];
        // Snap to the clip's start/end when within a few pixels, so "cut everything before/after here"
        // really reaches the edge.
        const snap = 8 * this._secPerPx();
        if (a < snap) a = 0;
        if (this.dur - b < snap) b = this.dur;
        this.sel = [a, b];
        this.requestDraw();
      }
    });
    c.addEventListener('pointerup', () => {
      if (downX === null) return;
      if (!dragging) {
        // Scrub: jump there, and keep playing only if it was already playing.
        this.sel = null;
        if (this.playing) this.play({ from: downT });
        else this.cursor = downT;
      }
      downX = null;
      this.draw();
      this.onChange();
    });
  }

  /** Save the current cut list for undo (a new edit clears the redo stack). */
  _snapshot() {
    this.history.push(this.removed.map((iv) => iv.slice()));
    if (this.history.length > 50) this.history.shift();
    this.future = [];
  }

  /** Kept (not removed) segments of the recording, in order. */
  keptSegments() {
    const out = [];
    let t = 0;
    for (const [a, b] of this.removed) {
      if (a - t > MP_MIN_SEG) out.push([t, a]);
      t = Math.max(t, b);
    }
    if (this.dur - t > MP_MIN_SEG) out.push([t, this.dur]);
    return out;
  }

  /** Total length of the edited clip in seconds. */
  keptDuration() {
    return this.keptSegments().reduce((s, [a, b]) => s + (b - a), 0);
  }

  /** Remove the selected range from the clip. */
  cutSelection() {
    if (!this.sel) return;
    this._snapshot();
    this.removed = mpMergeIntervals([...this.removed, this.sel], this.dur);
    this.sel = null;
    this._changed();
  }

  /** Keep only the selected range (removes everything outside it). */
  trimToSelection() {
    if (!this.sel) return;
    this._snapshot();
    this.removed = mpMergeIntervals([...this.removed, [0, this.sel[0]], [this.sel[1], this.dur]], this.dur);
    this.sel = null;
    this._changed();
  }

  /** Trim exactly to the subtitle timings (first band start to last band end), discarding the recording padding. */
  fitToSubtitles(marginBefore = 0, marginAfter = 0) {
    if (!this.canFitToSubtitles(marginBefore, marginAfter)) return;
    const a = Math.min(...this.spans.map((s) => s.start)) - marginBefore;
    const b = Math.max(...this.spans.map((s) => s.end)) + marginAfter;
    this._snapshot();
    this.removed = mpMergeIntervals([[0, a], [b, this.dur]], this.dur);
    this.sel = null;
    this._changed();
  }

  /**
   * False when "Trim to sentence" would do nothing: the kept audio already starts and ends exactly at the
   * subtitle timing (so a second press doesn't add a no-op step to undo).
   */
  canFitToSubtitles(marginBefore = 0, marginAfter = 0) {
    if (!this.spans.length) return false;
    const a = Math.max(0, Math.min(...this.spans.map((s) => s.start)) - marginBefore);
    const b = Math.min(this.dur, Math.max(...this.spans.map((s) => s.end)) + marginAfter);
    const kept = this.keptSegments();
    if (!kept.length) return true;
    const eps = 1e-3;
    return Math.abs(kept[0][0] - a) > eps || Math.abs(kept[kept.length - 1][1] - b) > eps;
  }

  /** Undo the last edit. */
  undo() {
    if (!this.history.length) return;
    this.future.push(this.removed);
    this.removed = this.history.pop();
    this._changed();
  }

  /** Redo the last undone edit. */
  redo() {
    if (!this.future.length) return;
    this.history.push(this.removed);
    this.removed = this.future.pop();
    this._changed();
  }

  /** Remove all edits. */
  resetEdits() {
    if (!this.removed.length) return;
    this._snapshot();
    this.removed = [];
    this.sel = null;
    this._changed();
  }

  /** Redraw and notify after an edit. */
  _changed() {
    this.stop();
    this.draw();
    this.onChange();
  }

  /**
   * Play the edited clip (or only the selection). Starts from `from` if given, else from the paused
   * position (the cursor), restarting from the beginning if nothing is left after the cursor.
   */
  play({ from, selectionOnly = false } = {}) {
    this.stop();
    const ctx = MP.audioCtx();
    const base = selectionOnly && this.sel ? [this.sel] : this.keptSegments();
    /** Segments clipped to start at time t. */
    const after = (t) => base.map(([a, b]) => [Math.max(a, t), b]).filter(([a, b]) => b - a > MP_MIN_SEG);
    let segs = after(from !== undefined ? from : this.cursor);
    if (!segs.length && from === undefined) segs = after(0);
    let when = ctx.currentTime + 0.05;
    this.timeline = [];
    for (const [a, b] of segs) {
      const len = b - a;
      const src = ctx.createBufferSource();
      src.buffer = this.buffer;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, when);
      g.gain.linearRampToValueAtTime(1, when + MP_FADE);
      g.gain.setValueAtTime(1, when + Math.max(MP_FADE, len - MP_FADE));
      g.gain.linearRampToValueAtTime(0, when + len);
      src.connect(g).connect(ctx.destination);
      src.start(when, a, len);
      this.sources.push(src);
      this.timeline.push({ when, a, b });
      when += len;
    }
    this._endAt = when;
    this._tick();
    if (this.sources.length) this.onPlayState(true);
  }

  /** True while the clip is playing. */
  get playing() {
    return this.sources.length > 0;
  }

  /** Stop (pause) playback; the cursor stays where it stopped so the next play resumes there. */
  stop() {
    const wasPlaying = this.sources.length > 0;
    if (wasPlaying && this.playhead !== null) this.cursor = this.playhead;
    for (const s of this.sources) { try { s.stop(); } catch (e) { /* not started */ } }
    this.sources = [];
    this.timeline = [];
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
    if (this.playhead !== null) { this.playhead = null; this.draw(); }
    if (wasPlaying) this.onPlayState(false);
  }

  /** Animate the playhead during playback. */
  _tick() {
    const now = MP.audioCtx().currentTime;
    if (now >= this._endAt) {
      this.stop();
      this.cursor = 0; // finished: the next play starts from the beginning
      this.draw();
      return;
    }
    const seg = this.timeline.find((s) => now >= s.when && now < s.when + (s.b - s.a));
    this.playhead = seg ? seg.a + (now - seg.when) : null;
    // When zoomed, page the view along so the playhead stays visible.
    if (this.zoomed && this.playhead !== null
      && (this.playhead > this.viewStart + this.viewLen * 0.95 || this.playhead < this.viewStart)) {
      this._setView(this.playhead - this.viewLen * 0.05, this.viewLen, false);
    }
    this.draw();
    this._raf = requestAnimationFrame(() => this._tick());
  }

  /** Min/max peaks per pixel column for the visible window, cached per width and view. */
  _peaks(width) {
    const key = `${width}|${this.viewStart}|${this.viewLen}`;
    if (this._peaksKey === key) return this._peaksCache;
    const sr = this.buffer.sampleRate;
    const per = (this.viewLen * sr) / width;
    const first = this.viewStart * sr;
    const n = this.mono.length;
    const peaks = new Float32Array(width * 2);
    for (let x = 0; x < width; x++) {
      const s = Math.min(n - 1, Math.floor(first + x * per));
      const e = Math.min(n, Math.max(s + 1, Math.floor(first + (x + 1) * per)));
      let lo = this.mono[s];
      let hi = this.mono[s];
      for (let i = s + 1; i < e; i++) {
        const v = this.mono[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      peaks[x * 2] = Math.min(0, lo) / this._peakMax; // visual normalisation only
      peaks[x * 2 + 1] = Math.max(0, hi) / this._peakMax;
    }
    this._peaksKey = key;
    this._peaksCache = peaks;
    return peaks;
  }

  /** Position the scrollbar thumb for the current view; hidden look when not zoomed. */
  _drawScrollbar() {
    if (!this.scrollbar) return;
    const { track, thumb } = this.scrollbar;
    track.classList.toggle('mp-zoomed', this.zoomed);
    thumb.style.left = `${(this.viewStart / this.dur) * 100}%`;
    thumb.style.width = `${Math.max(2, (this.viewLen / this.dur) * 100)}%`;
  }

  /** Draw waveform, subtitle guides, cut regions, selection and playhead. */
  draw() {
    const c = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const cssW = c.clientWidth || 400;
    const cssH = c.clientHeight || 96;
    const W = Math.round(cssW * dpr);
    const H = Math.round(cssH * dpr);
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const g = c.getContext('2d');
    const xOf = (t) => ((t - this.viewStart) / this.viewLen) * W;
    this._drawScrollbar();
    g.clearRect(0, 0, W, H);
    g.fillStyle = '#f7f7f7';
    g.fillRect(0, 0, W, H);

    g.fillStyle = 'rgba(255, 200, 0, 0.16)';
    for (const s of this.spans) g.fillRect(xOf(s.start), 0, Math.max(1, xOf(s.end) - xOf(s.start)), H);

    const peaks = this._peaks(W);
    const mid = H / 2;
    const isRemoved = (t) => this.removed.some(([a, b]) => t >= a && t <= b);
    for (let x = 0; x < W; x++) {
      const t = this.viewStart + (x / W) * this.viewLen;
      g.fillStyle = isRemoved(t) ? '#d5d5d5' : '#1cb0f6';
      const lo = peaks[x * 2];
      const hi = peaks[x * 2 + 1];
      g.fillRect(x, mid - hi * mid * 0.92, 1, Math.max(1, (hi - lo) * mid * 0.92));
    }

    for (const [a, b] of this.removed) {
      const xa = Math.max(xOf(a), -H); // clamp to the visible area (zoomed views can push these far off-canvas)
      const xb = Math.min(xOf(b), W + H);
      if (xb <= 0 || xa >= W) continue;
      g.fillStyle = 'rgba(255, 255, 255, 0.55)';
      g.fillRect(xa, 0, xb - xa, H);
      g.save();
      g.beginPath();
      g.rect(xa, 0, xb - xa, H);
      g.clip();
      g.strokeStyle = 'rgba(255, 75, 75, 0.45)';
      g.lineWidth = dpr;
      g.beginPath();
      for (let x = xa - H; x < xb; x += 8 * dpr) {
        g.moveTo(x, H);
        g.lineTo(x + H, 0);
      }
      g.stroke();
      g.restore();
    }

    if (this.sel) {
      const x0 = xOf(this.sel[0]);
      const x1 = xOf(this.sel[1]);
      g.fillStyle = 'rgba(28, 176, 246, 0.16)';
      g.fillRect(x0, 0, x1 - x0, H);
      // Outline the selection's left/right edges only where they're inside the clip; a side that touches
      // the clip's start/end runs flush into the container border instead of leaving a visible gap.
      g.fillStyle = '#1899d6';
      const w = 2 * dpr;
      if (this.sel[0] > 0) g.fillRect(x0, 0, w, H);
      if (this.sel[1] < this.dur) g.fillRect(x1 - w, 0, w, H);
      g.fillRect(x0, 0, x1 - x0, w);
      g.fillRect(x0, H - w, x1 - x0, w);
    }

    if (this.playhead !== null) {
      g.fillStyle = '#4b4b4b';
      g.fillRect(xOf(this.playhead), 0, Math.max(1, 2 * dpr), H);
    } else if (this.cursor > 0) {
      g.fillStyle = 'rgba(75, 75, 75, 0.55)';
      g.fillRect(xOf(this.cursor), 0, Math.max(1, 2 * dpr), H);
    }
  }

  /** Render the edited clip to mono 44.1 kHz MP3 bytes. */
  async exportMp3(bitrate = 128) {
    const sr = this.buffer.sampleRate;
    const segs = this.keptSegments();
    const total = segs.reduce((n, [a, b]) => n + Math.round((b - a) * sr), 0);
    if (!total) throw new Error('The clip is empty. Undo some cuts first.');
    const joined = new Float32Array(total);
    const fadeN = Math.round(MP_FADE * sr);
    let o = 0;
    for (const [a, b] of segs) {
      const s = Math.round(a * sr);
      const n = Math.round((b - a) * sr);
      for (let i = 0; i < n; i++) {
        let v = this.mono[s + i] || 0;
        if (i < fadeN) v *= i / fadeN;
        if (n - i < fadeN) v *= (n - i) / fadeN;
        joined[o + i] = v;
      }
      o += n;
    }
    return MP.encodeMp3(joined, sr, bitrate);
  }
};

/** Resample mono PCM to 44.1 kHz and encode it as MP3 with lamejs. Returns Uint8Array. */
MP.encodeMp3 = async function encodeMp3(samples, sampleRate, bitrate = 128) {
  const outRate = 44100;
  let pcm = samples;
  if (sampleRate !== outRate) {
    const off = new OfflineAudioContext(1, Math.ceil(samples.length * outRate / sampleRate), outRate);
    const buf = off.createBuffer(1, samples.length, sampleRate);
    buf.copyToChannel(samples, 0);
    const src = off.createBufferSource();
    src.buffer = buf;
    src.connect(off.destination);
    src.start();
    pcm = (await off.startRendering()).getChannelData(0);
  }
  const int16 = new Int16Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    const v = Math.max(-1, Math.min(1, pcm[i]));
    int16[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  const enc = new lamejs.Mp3Encoder(1, outRate, bitrate);
  const parts = [];
  for (let i = 0; i < int16.length; i += 1152) {
    const out = enc.encodeBuffer(int16.subarray(i, i + 1152));
    if (out.length) parts.push(new Uint8Array(out.buffer, out.byteOffset, out.length).slice());
  }
  const tail = enc.flush();
  if (tail.length) parts.push(new Uint8Array(tail.buffer, tail.byteOffset, tail.length).slice());
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { bytes.set(p, o); o += p.length; }
  return bytes;
};
