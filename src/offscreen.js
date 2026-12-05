/* Offscreen document: holds tab-capture audio streams, plays them back to the speakers, and records clips. */
/* global chrome */

/** tabId -> { stream, ctx, recorder, chunks } */
const captures = new Map();

/** Convert a Blob to a base64 string. */
async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** True if the tab's capture stream exists and its audio track is still live. */
function isLive(cap) {
  return !!cap && cap.stream.getAudioTracks().some((t) => t.readyState === 'live');
}

/** Start capturing a tab from a stream id and route it back to the speakers (capture mutes the tab otherwise). */
async function arm(tabId, streamId) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false,
  });
  const ctx = new AudioContext();
  ctx.createMediaStreamSource(stream).connect(ctx.destination);
  const cap = { stream, ctx, recorder: null, chunks: [] };
  stream.getAudioTracks().forEach((t) => t.addEventListener('ended', () => release(tabId)));
  captures.set(tabId, cap);
}

/** Stop a tab's capture and free its resources. */
function release(tabId) {
  const cap = captures.get(tabId);
  if (!cap) return;
  captures.delete(tabId);
  try { if (cap.recorder && cap.recorder.state !== 'inactive') cap.recorder.stop(); } catch (e) { /* ignore */ }
  cap.stream.getTracks().forEach((t) => t.stop());
  cap.ctx.close().catch(() => {});
}

/** Get a live capture for the tab or throw a user-facing error. */
function requireCapture(tabId) {
  const cap = captures.get(tabId);
  if (!isLive(cap)) {
    if (cap) release(tabId);
    throw new Error('Audio capture is off for this tab. Click the Manapua toolbar icon (or press Alt+K), then retry.');
  }
  return cap;
}

/** Begin recording; resolves once the MediaRecorder has actually started. */
function recStart(tabId) {
  const cap = requireCapture(tabId);
  if (cap.recorder && cap.recorder.state !== 'inactive') cap.recorder.stop();
  const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
  const recorder = new MediaRecorder(cap.stream, { mimeType, audioBitsPerSecond: 192000 });
  cap.recorder = recorder;
  cap.chunks = [];
  recorder.addEventListener('dataavailable', (e) => { if (e.data && e.data.size) cap.chunks.push(e.data); });
  return new Promise((resolve, reject) => {
    recorder.addEventListener('start', () => resolve({ mimeType }), { once: true });
    recorder.addEventListener('error', (e) => reject(e.error || new Error('MediaRecorder error')), { once: true });
    recorder.start();
  });
}

/** Stop recording and return { base64, mimeType }. */
function recStop(tabId) {
  const cap = requireCapture(tabId);
  const recorder = cap.recorder;
  if (!recorder || recorder.state === 'inactive') throw new Error('Not recording');
  return new Promise((resolve, reject) => {
    recorder.addEventListener('stop', async () => {
      try {
        const blob = new Blob(cap.chunks, { type: recorder.mimeType });
        cap.recorder = null;
        cap.chunks = [];
        resolve({ base64: await blobToBase64(blob), mimeType: blob.type });
      } catch (e) {
        reject(e);
      }
    }, { once: true });
    recorder.stop();
  });
}

/** Abort a recording and discard its data. */
function recCancel(tabId) {
  const cap = captures.get(tabId);
  if (cap && cap.recorder && cap.recorder.state !== 'inactive') cap.recorder.stop();
  if (cap) { cap.recorder = null; cap.chunks = []; }
  return true;
}

/** Dispatch one command from the service worker. */
async function handle(msg) {
  switch (msg.type) {
    case 'status': {
      const cap = captures.get(msg.tabId);
      if (cap && !isLive(cap)) release(msg.tabId);
      return { armed: isLive(captures.get(msg.tabId)) };
    }
    case 'arm': return arm(msg.tabId, msg.streamId);
    case 'rec-start': return recStart(msg.tabId);
    case 'rec-stop': return recStop(msg.tabId);
    case 'rec-cancel': return recCancel(msg.tabId);
    default: throw new Error('Unknown offscreen command ' + msg.type);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return false;
  handle(msg).then(
    (result) => sendResponse({ ok: true, result }),
    (err) => sendResponse({ ok: false, error: String((err && err.message) || err) }),
  );
  return true;
});
