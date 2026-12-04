/* Audio capture backends behind one interface.
 *   'tab'    - chrome.tabCapture via the service worker + offscreen document (default; invisible to the user).
 *   'system' - screen-share with system audio (getDisplayMedia) in this content script. Used on Netflix when it
 *              plays through Windows Media Foundation, whose audio never reaches Chrome's tab-capture pipeline. */
/* global MP */
'use strict';

MP.capture = {
  _sys: null,
  _pending: null,
  /** Called when system capture starts or stops (UI refresh hook). */
  onChange: () => {},

  /** True if a system-audio share is active. */
  systemLive() {
    return !!this._sys && this._sys.audioStream.getAudioTracks().some((t) => t.readyState === 'live');
  },

  /**
   * Start a system-audio share. MUST be called synchronously from a click handler (getDisplayMedia needs
   * a user gesture). Resolves once the share is running.
   */
  requestSystem() {
    if (this.systemLive()) return Promise.resolve();
    if (this._pending) return this._pending;
    const p = navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'monitor', frameRate: { ideal: 1, max: 5 } },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      systemAudio: 'include',
      monitorTypeSurfaces: 'include',
      preferCurrentTab: false,
      surfaceSwitching: 'exclude',
    }).then((stream) => {
      const audio = stream.getAudioTracks();
      const video = stream.getVideoTracks()[0];
      const surface = video && video.getSettings ? video.getSettings().displaySurface : '';
      if (!audio.length || surface === 'browser') {
        stream.getTracks().forEach((t) => t.stop());
        throw new Error(surface === 'browser'
          ? 'Sharing a tab won\'t work for Netflix. Click Record again, choose "Entire screen", and turn on "Share system audio".'
          : 'No audio was shared. Click Record again, choose "Entire screen", and turn on "Share system audio".');
      }
      const audioStream = new MediaStream(audio);
      this._sys = { stream, audioStream, recorder: null, chunks: [] };
      stream.getTracks().forEach((t) => t.addEventListener('ended', () => this.releaseSystem()));
      this.onChange();
    }, (err) => {
      if (err && err.name === 'NotAllowedError') throw new Error('Screen sharing was cancelled, so there\'s no audio to record.');
      throw err;
    }).finally(() => { this._pending = null; });
    this._pending = p;
    return p;
  },

  /** Stop the system-audio share. */
  releaseSystem() {
    const sys = this._sys;
    if (!sys) return;
    this._sys = null;
    try { if (sys.recorder && sys.recorder.state !== 'inactive') sys.recorder.stop(); } catch (e) { /* ignore */ }
    sys.stream.getTracks().forEach((t) => t.stop());
    this.onChange();
  },

  /** Whether the given capture mode is ready to record. */
  async isReady(mode) {
    if (mode === 'system') return this.systemLive();
    return !!(await MP.bg('capture-status')).armed;
  },

  /** Start recording; resolves when the recorder has started. */
  start(mode) {
    if (mode !== 'system') return MP.bg('rec-start');
    const sys = this._sys;
    if (!this.systemLive()) throw new Error('System audio sharing has stopped. Click Record to share again.');
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
    const recorder = new MediaRecorder(sys.audioStream, { mimeType, audioBitsPerSecond: 192000 });
    sys.recorder = recorder;
    sys.chunks = [];
    recorder.addEventListener('dataavailable', (e) => { if (e.data && e.data.size) sys.chunks.push(e.data); });
    return new Promise((resolve, reject) => {
      recorder.addEventListener('start', () => resolve({ mimeType }), { once: true });
      recorder.addEventListener('error', (e) => reject(e.error || new Error('MediaRecorder error')), { once: true });
      recorder.start();
    });
  },

  /** Stop recording and return { bytes: Uint8Array, mimeType }. */
  async stop(mode) {
    if (mode !== 'system') {
      const res = await MP.bg('rec-stop');
      return { bytes: MP.base64ToBytes(res.base64), mimeType: res.mimeType };
    }
    const sys = this._sys;
    const recorder = sys && sys.recorder;
    if (!recorder || recorder.state === 'inactive') throw new Error('Recording stopped unexpectedly (was screen sharing stopped?).');
    const blob = await new Promise((resolve) => {
      recorder.addEventListener('stop', () => resolve(new Blob(sys.chunks, { type: recorder.mimeType })), { once: true });
      recorder.stop();
    });
    sys.recorder = null;
    sys.chunks = [];
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mimeType: blob.type };
  },

  /** Abort a recording and discard its data. */
  async cancel(mode) {
    if (mode !== 'system') { await MP.bg('rec-cancel'); return; }
    const sys = this._sys;
    if (sys && sys.recorder && sys.recorder.state !== 'inactive') sys.recorder.stop();
    if (sys) { sys.recorder = null; sys.chunks = []; }
  },
};
