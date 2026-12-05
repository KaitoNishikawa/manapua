/* Real-time clip recording: seek just before the range, play, and record the tab's audio until the range ends.
 * Netflix audio is DRM-protected, so it can't be extracted from the stream; it has to be played and captured. */
/* global MP */
'use strict';

const MP_NOT_ARMED = 'Audio capture is off for this tab. Click the Manapua toolbar icon (or press Alt+K), then press Record again.';

/** Wait for a seek to settle near a target time and for enough data to play. */
async function mpWaitForSeek(adapter, target) {
  await MP.sleep(120);
  return MP.waitUntil(() => {
    const v = adapter.getVideo();
    return v && !v.seeking && v.readyState >= 3 && Math.abs(v.currentTime - target) < 6;
  }, 15000, 50);
}

/**
 * Record the media range [t0, t1] (seconds) with capture mode 'tab' or 'system' (see capture.js).
 * onProgress(fraction) is called while recording.
 * Returns { bytes, mimeType, mediaStart, mediaEnd, warnings, gain } where mediaStart is the video time at recording
 * time 0 and gain is the volume factor to apply after decoding (the player volume in 'element' mode, else 1).
 */
MP.recordRange = async function recordRange(adapter, t0, t1, onProgress = () => {}, mode = 'tab') {
  if (!(await MP.capture.isReady(mode))) {
    throw new Error(mode === 'system' ? 'System audio sharing isn\'t on. Click Record to share again.' : MP_NOT_ARMED);
  }
  let video = adapter.getVideo();
  if (!video) throw new Error('No video element found');
  if (video.muted || video.volume === 0) throw new Error('The video is muted. Unmute it so its audio can be recorded.');
  const warnings = [];
  if (Math.abs(video.playbackRate - 1) > 0.01) warnings.push(`Playback speed is ${video.playbackRate}x, so the clip will be at that speed too.`);

  await adapter.pause();
  let target = Math.max(0, t0 - 0.8);
  await adapter.seek(target);
  await mpWaitForSeek(adapter, target);
  video = adapter.getVideo();
  if (video.currentTime > t0) {
    target = Math.max(0, t0 - 5);
    await adapter.seek(target);
    await mpWaitForSeek(adapter, target);
  }

  let started = false;
  // Progress runs from where playback starts (including the unrecorded lead-in before t0), so the bar
  // moves as soon as audio is audible.
  const playStart = Math.min(adapter.getVideo().currentTime, t0);
  /** Report progress for the current playback position. */
  const report = (v) => onProgress(Math.max(0, Math.min(1, (v.currentTime - playStart) / Math.max(0.1, t1 - playStart))));
  try {
    await adapter.play();
    const reached = await MP.waitUntil(() => {
      const v = adapter.getVideo();
      if (v) report(v);
      return v && v.currentTime >= t0 - 0.02;
    }, 20000, 10);
    if (!reached) throw new Error('Playback did not reach the start of the clip (buffering?). Try again.');

    const before = adapter.getVideo().currentTime;
    // captureStream() ('element' mode) records the media before the element's volume is applied, so remember
    // the player volume (YouTube's slider, and its loudness normalization) to scale the clip to what was heard.
    // Tab and system capture already include it.
    const gain = mode === 'element' ? adapter.getVideo().volume : 1;
    await MP.capture.start(mode);
    started = true;
    const after = adapter.getVideo().currentTime;
    const mediaStart = (before + after) / 2;

    let stalls = 0;
    const onWaiting = () => { stalls++; };
    video = adapter.getVideo();
    video.addEventListener('waiting', onWaiting);
    const done = await MP.waitUntil(() => {
      const v = adapter.getVideo();
      if (!v) return false;
      report(v);
      return v.currentTime >= t1 || v.ended;
    }, (t1 - t0) * 1000 + 30000, 30);
    video.removeEventListener('waiting', onWaiting);
    const mediaEnd = adapter.getVideo().currentTime;

    const res = await MP.capture.stop(mode);
    started = false;
    await adapter.pause();
    if (!done) throw new Error('Recording timed out (video stalled?). Try again.');
    if (stalls) warnings.push('The video buffered during recording, so the audio may have a gap.');
    return { bytes: res.bytes, mimeType: res.mimeType, mediaStart, mediaEnd, warnings, gain };
  } finally {
    if (started) {
      await MP.capture.cancel(mode).catch(() => {});
      await adapter.pause().catch(() => {});
    }
  }
};
