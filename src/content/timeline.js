/* Video timeline strip for the Record step: subtitle lines as blocks, draggable start/end handles for the
 * recording range, zoom/scroll like the waveform editor, and a playhead that travels during recording. */
/* global MP */
'use strict';

const MP_TL_MIN_VIEW = 0.5; // seconds
const MP_TL_MAX_VIEW = 180;
const MP_TL_MIN_RANGE = 0.2;

MP.Timeline = class Timeline {
  /**
   * canvas/scrollbar: elements. cues: all subtitle cues. selected: [firstIdx, lastIdx] of the sentence's lines.
   * range: { t0, t1 } in video seconds. duration: video length. onChange(range): called while a handle moves.
   */
  constructor({ canvas, scrollbar, cues, selected, range, duration, onChange = () => {} }) {
    this.canvas = canvas;
    this.scrollbar = scrollbar;
    this.cues = cues;
    this.selected = selected;
    this.range = { ...range };
    this.duration = duration;
    this.onChange = onChange;
    this.playhead = null;
    this.locked = false;
    const margin = Math.max(1.5, (range.t1 - range.t0) * 0.5);
    this.viewStart = 0;
    this.viewLen = 1;
    this._setView(range.t0 - margin, range.t1 - range.t0 + 2 * margin, false);
    this._bind();
  }

  /** Clamp and set the visible window. */
  _setView(start, len, redraw = true) {
    const maxLen = Math.min(MP_TL_MAX_VIEW, this.duration);
    len = Math.max(Math.min(MP_TL_MIN_VIEW, maxLen), Math.min(maxLen, len));
    this.viewStart = Math.max(0, Math.min(this.duration - len, start));
    this.viewLen = len;
    if (redraw) this.requestDraw();
  }

  /**
   * Redraw on the next animation frame (at most once per frame). Pointer and wheel events only update state
   * and call this, so fast drags never queue up redraws and the timeline can't fall behind the cursor.
   * A handle move is reported to onChange from the same frame.
   */
  requestDraw() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = 0;
      this.draw();
      if (this._rangeDirty) {
        this._rangeDirty = false;
        this.onChange({ ...this.range });
      }
    });
  }

  /** Video time at a canvas x (CSS px). */
  _timeAtX(x) {
    return this.viewStart + (x / (this.canvas.clientWidth || 1)) * this.viewLen;
  }

  /** Canvas x (CSS px) of a video time. */
  _xOf(t) {
    return ((t - this.viewStart) / this.viewLen) * (this.canvas.clientWidth || 1);
  }

  /** Zoom by a factor around the middle of the recording range (or the view centre if it's off-screen). */
  zoomBy(factor) {
    const mid = (this.range.t0 + this.range.t1) / 2;
    const anchor = mid >= this.viewStart && mid <= this.viewStart + this.viewLen ? mid : this.viewStart + this.viewLen / 2;
    const len = this.viewLen * factor;
    this._setView(anchor - (anchor - this.viewStart) * (len / this.viewLen), len);
  }

  /** Scroll the view by dt seconds. */
  pan(dt) {
    this._setView(this.viewStart + dt, this.viewLen);
  }

  /** Show the travelling line at video time t (null hides it); scrolls to keep it visible. */
  setPlayhead(t) {
    this.playhead = t;
    if (t !== null && (t < this.viewStart || t > this.viewStart + this.viewLen)) this._setView(t - this.viewLen * 0.1, this.viewLen, false);
    this.requestDraw(); // called from a fast progress timer: still draw at most once per frame
  }

  /** Replace the range (e.g. reset to subtitle timing). */
  setRange(range) {
    this.range = { ...range };
    this.draw();
  }

  /**
   * Pointer: drag a handle to move it (dragging past an edge scrolls), drag anywhere else to pan.
   * Wheel: Ctrl zooms, plain scrolls. Scrollbar: drag or click.
   */
  _bind() {
    const c = this.canvas;
    let drag = null;
    /** Which handle (if any) is within grabbing distance of x. */
    const handleAt = (x) => {
      const d0 = Math.abs(x - this._xOf(this.range.t0));
      const d1 = Math.abs(x - this._xOf(this.range.t1));
      if (Math.min(d0, d1) > 10) return null;
      return d0 <= d1 ? 't0' : 't1';
    };
    let rect = null; // canvas box, measured once per drag (no layout reads while dragging)
    c.addEventListener('pointerdown', (e) => {
      rect = c.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const which = this.locked ? null : handleAt(x);
      c.setPointerCapture(e.pointerId);
      // On a handle: move it. Anywhere else: click-and-drag pans the timeline.
      drag = which ? { handle: which } : { pan: true, x: e.clientX, start: this.viewStart };
      c.style.cursor = which ? 'ew-resize' : 'grabbing';
    });
    c.addEventListener('pointermove', (e) => {
      if (!drag) {
        const x = e.clientX - c.getBoundingClientRect().left;
        const cursor = !this.locked && handleAt(x) ? 'ew-resize' : 'grab';
        if (c.style.cursor !== cursor) c.style.cursor = cursor;
        return;
      }
      const r = rect;
      const x = e.clientX - r.left;
      if (drag.pan) {
        this._setView(drag.start - (e.clientX - drag.x) * (this.viewLen / (r.width || 1)), this.viewLen);
        return;
      }
      if (x < 0 || x > r.width) this.pan((x < 0 ? x : x - r.width) * (this.viewLen / r.width) * 0.5);
      const xc = Math.max(0, Math.min(r.width, x));
      const t = Math.max(0, Math.min(this.duration, this.viewStart + (xc / (r.width || 1)) * this.viewLen));
      if (drag.handle === 't0') this.range.t0 = Math.min(t, this.range.t1 - MP_TL_MIN_RANGE);
      else this.range.t1 = Math.max(t, this.range.t0 + MP_TL_MIN_RANGE);
      this._rangeDirty = true;
      this.requestDraw();
    });
    const end = () => {
      drag = null;
      c.style.cursor = 'grab';
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) this.zoomBy(Math.exp(e.deltaY * 0.0025));
      else this.pan((Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * (this.viewLen / (c.clientWidth || 1)));
    }, { passive: false });

    const { track, thumb } = this.scrollbar;
    let sdrag = null;
    thumb.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      thumb.setPointerCapture(e.pointerId);
      sdrag = { x: e.clientX, start: this.viewStart, w: track.clientWidth || 1 };
    });
    thumb.addEventListener('pointermove', (e) => {
      if (sdrag) this._setView(sdrag.start + ((e.clientX - sdrag.x) / sdrag.w) * this.duration, this.viewLen);
    });
    thumb.addEventListener('pointerup', () => { sdrag = null; });
    track.addEventListener('pointerdown', (e) => {
      if (e.target !== track) return;
      const r = track.getBoundingClientRect();
      this._setView(((e.clientX - r.left) / (r.width || 1)) * this.duration - this.viewLen / 2, this.viewLen);
    });
  }

  /** Draw ticks, subtitle blocks, the range with its handles, and the playhead. */
  draw() {
    const c = this.canvas;
    if (!c.isConnected) return;
    const dpr = window.devicePixelRatio || 1;
    const cssW = c.clientWidth || 600;
    const cssH = c.clientHeight || 84;
    if (c.width !== Math.round(cssW * dpr) || c.height !== Math.round(cssH * dpr)) {
      c.width = Math.round(cssW * dpr);
      c.height = Math.round(cssH * dpr);
    }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cssW, cssH);
    g.fillStyle = '#f7f7f7';
    g.fillRect(0, 0, cssW, cssH);

    // Time ticks along the bottom.
    const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60];
    const step = steps.find((s) => (s / this.viewLen) * cssW >= 70) || 60;
    g.fillStyle = '#afafaf';
    g.font = '11px system-ui, sans-serif';
    g.textBaseline = 'bottom';
    for (let t = Math.ceil(this.viewStart / step) * step; t <= this.viewStart + this.viewLen; t += step) {
      const x = this._xOf(t);
      g.fillRect(x, cssH - 16, 1, 4);
      g.fillText(MP.fmtTime(t, step < 1), x + 3, cssH - 2);
    }

    // Subtitle lines as blocks (selected ones yellow), with their text.
    const top = 16;
    const h = cssH - 40;
    g.textBaseline = 'middle';
    g.font = '12px "Roboto", "Segoe UI", Arial, "Yu Gothic UI", "Meiryo", "Hiragino Sans", "Noto Sans JP", sans-serif';
    this.cues.forEach((cue, i) => {
      if (cue.end < this.viewStart || cue.start > this.viewStart + this.viewLen) return;
      const x0 = this._xOf(cue.start);
      const w = Math.max(2, this._xOf(cue.end) - x0);
      const sel = i >= this.selected[0] && i <= this.selected[1];
      g.fillStyle = sel ? 'rgba(255, 200, 0, 0.45)' : '#e5e5e5';
      g.fillRect(x0, top, w, h);
      if (w > 24) {
        g.save();
        g.beginPath();
        g.rect(x0 + 4, top, w - 8, h);
        g.clip();
        g.fillStyle = sel ? '#7a5c00' : '#8a8a8a';
        g.fillText(cue.text, x0 + 5, top + h / 2);
        g.restore();
      }
    });

    // Dim outside the recording range, then the two handles.
    const xa = this._xOf(this.range.t0);
    const xb = this._xOf(this.range.t1);
    g.fillStyle = 'rgba(255, 255, 255, 0.6)';
    if (xa > 0) g.fillRect(0, 0, xa, cssH - 18);
    if (xb < cssW) g.fillRect(xb, 0, cssW - xb, cssH - 18);
    g.fillStyle = 'rgba(28, 176, 246, 0.10)';
    g.fillRect(xa, 0, xb - xa, cssH - 18);
    for (const x of [xa, xb]) {
      g.fillStyle = this.locked ? '#9cd6f5' : '#1cb0f6';
      g.fillRect(x - 1.5, 6, 3, cssH - 24);
      g.beginPath();
      g.arc(x, 8, 7, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#fff';
      g.lineWidth = 2;
      g.stroke();
    }

    if (this.playhead !== null) {
      g.fillStyle = '#ff4b4b';
      g.fillRect(this._xOf(this.playhead) - 1, 0, 2, cssH - 18);
    }

    if (this.scrollbar) {
      const { track, thumb } = this.scrollbar;
      track.classList.add('mp-zoomed');
      thumb.style.left = `${(this.viewStart / this.duration) * 100}%`;
      thumb.style.width = `${Math.max(2, (this.viewLen / this.duration) * 100)}%`;
    }
  }
};
