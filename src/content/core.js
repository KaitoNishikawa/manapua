/* manapua content-script core: shared namespace and small helpers. All content scripts share this world's globals. */
/* global chrome */
'use strict';

const MP = {};

/** Send a message to the service worker and unwrap its {ok, result, error} reply. */
MP.bg = function bg(type, payload = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type, ...payload }, (res) => {
      const err = chrome.runtime.lastError;
      if (err) { reject(new Error(err.message)); return; }
      if (!res) { reject(new Error('No response from background for ' + type)); return; }
      if (res.ok) resolve(res.result); else reject(new Error(res.error));
    });
  });
};

(() => {
  let seq = 0;
  const pending = new Map();
  document.addEventListener('manapua:page-response', (e) => {
    let msg;
    try { msg = JSON.parse(e.detail); } catch (err) { return; }
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(msg.error)); else p.resolve(msg.result);
  });

  /** Call a handler in the page-world script (Netflix/YouTube player APIs live there). */
  MP.pageCall = function pageCall(method, args = {}, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const id = `${++seq}-${Math.random().toString(36).slice(2)}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Page call ${method} timed out`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      document.dispatchEvent(new CustomEvent('manapua:page-request', {
        detail: JSON.stringify({ id, method, args }),
      }));
    });
  };
})();

/** Promise-based sleep. */
MP.sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Poll a predicate until it returns truthy or the timeout elapses; resolves to the predicate's value or false. */
MP.waitUntil = async function waitUntil(pred, timeoutMs = 10000, intervalMs = 20) {
  const end = performance.now() + timeoutMs;
  for (;;) {
    const v = pred();
    if (v) return v;
    if (performance.now() > end) return false;
    await MP.sleep(intervalMs);
  }
};

/** Escape text for safe insertion into HTML. */
MP.escapeHtml = function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
};

/** Encode bytes as base64. */
MP.bytesToBase64 = function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
};

/** Decode base64 into bytes. */
MP.base64ToBytes = function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

/** Format seconds as m:ss.s (or h:mm:ss for long times). */
MP.fmtTime = function fmtTime(sec, withTenths = false) {
  sec = Math.max(0, sec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const ss = withTenths ? s.toFixed(1).padStart(4, '0') : String(Math.floor(s)).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

/**
 * Create a DOM element. attrs: className, text, html-free props, dataset via data-*, on* handlers.
 * children: nodes or strings.
 */
MP.el = function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'className') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k in node && !k.startsWith('data-') && k !== 'list') node[k] = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of [].concat(children)) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : String(c));
  }
  return node;
};

/** Shared AudioContext for editing/preview playback (created lazily after a user gesture). */
MP.audioCtx = function audioCtx() {
  if (!MP._ctx || MP._ctx.state === 'closed') MP._ctx = new AudioContext();
  if (MP._ctx.state === 'suspended') MP._ctx.resume().catch(() => {});
  return MP._ctx;
};

/** Decode compressed audio bytes into an AudioBuffer. */
MP.decodeAudio = function decodeAudio(bytes) {
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return MP.audioCtx().decodeAudioData(copy);
};

/** Play an AudioBuffer once; returns a stop function. */
MP.playBuffer = function playBuffer(buffer) {
  const ctx = MP.audioCtx();
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.connect(ctx.destination);
  src.start();
  return () => { try { src.stop(); } catch (e) { /* already stopped */ } };
};
