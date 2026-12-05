/* Runs in Netflix's page world: talks to Netflix's player API (seek/play/pause, subtitle track URLs).
 * The isolated content script calls it with 'manapua:page-request' events carrying JSON strings. */
(() => {
  'use strict';

  // ---------------------------------------------------------------- DRM detection
  // On Windows, Chrome may play Netflix through Media Foundation (hardware PlayReady / hardware Widevine).
  // That audio bypasses Chrome's pipeline, so tab capture records silence. We note which key system
  // the <video> actually uses so the content script can switch to system-audio capture.
  const accessInfo = new WeakMap();
  let currentDrm = null;

  /** Summarise a MediaKeySystemAccess: key system, robustness levels, and whether it's a hardware path. */
  function describeAccess(access) {
    let robustness = [];
    try {
      const cfg = access.getConfiguration();
      robustness = [...(cfg.videoCapabilities || []), ...(cfg.audioCapabilities || [])]
        .map((c) => c.robustness || '').filter(Boolean);
    } catch (e) { /* ignore */ }
    const keySystem = access.keySystem;
    const hardware = /playready/i.test(keySystem) || robustness.some((r) => /HW_SECURE|3000/.test(r));
    return { keySystem, robustness, hardware };
  }

  try {
    const origCreate = MediaKeySystemAccess.prototype.createMediaKeys;
    /** Remember which access produced each MediaKeys object. */
    MediaKeySystemAccess.prototype.createMediaKeys = function manapuaCreateMediaKeys() {
      const access = this;
      return origCreate.apply(this, arguments).then((mk) => {
        try { accessInfo.set(mk, describeAccess(access)); } catch (e) { /* ignore */ }
        return mk;
      });
    };
    const origSet = HTMLMediaElement.prototype.setMediaKeys;
    /** Record the DRM in use when Netflix attaches keys to a <video>. */
    HTMLMediaElement.prototype.setMediaKeys = function manapuaSetMediaKeys(mk) {
      if (mk && accessInfo.has(mk)) currentDrm = accessInfo.get(mk);
      return origSet.apply(this, arguments);
    };
  } catch (e) { /* EME unavailable */ }

  /** Netflix's internal player API object, if loaded. */
  function getAPI() {
    try {
      return window.netflix && window.netflix.appContext.state.playerApp.getAPI();
    } catch (e) {
      return undefined;
    }
  }

  /** The current Netflix session player (the one with seek/play/pause), if any. */
  function player() {
    const api = getAPI();
    const vp = api && api.videoPlayer;
    if (!vp || !vp.getAllPlayerSessionIds) return undefined;
    const ids = vp.getAllPlayerSessionIds() || [];
    if (!ids.length) return undefined;
    return vp.getVideoPlayerBySessionId(ids[ids.length - 1]);
  }

  /** Walk the active player session's state to find subtitle download URLs, keyed by track id. */
  function timedTextUrls() {
    const urls = new Map();
    let root;
    try {
      const ids = getAPI().videoPlayer.getAllPlayerSessionIds() || [];
      root = window.netflix.appContext.state.playerApp.getState().videoPlayer
        .cadmiumPlayerRepository.playersById[ids[ids.length - 1]];
    } catch (e) {
      return urls;
    }
    if (!root) return urls;
    const seen = new WeakSet();
    const stack = [[root, 0]];
    while (stack.length) {
      const [node, depth] = stack.pop();
      if (!node || typeof node !== 'object' || depth > 20 || seen.has(node)) continue;
      seen.add(node);
      if (node instanceof ArrayBuffer || ArrayBuffer.isView(node)) continue;
      try {
        if (node.type === 'timedtext' && typeof node.trackId === 'string' && Array.isArray(node.urls)
          && node.urls[0] && typeof node.urls[0].url === 'string' && !urls.has(node.trackId)) {
          urls.set(node.trackId, node.urls[0].url);
        }
      } catch (e) { /* getters may throw */ }
      let keys;
      try { keys = Array.isArray(node) ? [...node.keys()] : Object.keys(node); } catch (e) { continue; }
      for (const k of keys) {
        let v;
        try { v = node[k]; } catch (e) { continue; }
        if (v && typeof v === 'object') stack.push([v, depth + 1]);
      }
    }
    return urls;
  }

  /** Describe a Netflix timed-text track in a plain JSON-safe shape. */
  function describeTrack(t, currentId) {
    const isCC = t.rawTrackType === 'CLOSEDCAPTIONS';
    return {
      id: t.trackId,
      isDefault: t.trackId === currentId, // the track Netflix itself has selected (follows the user's language prefs)
      language: (t.bcp47 || '').toLowerCase(),
      label: `${t.displayName || t.bcp47}${isCC ? ' [CC]' : ''}`,
      isCC,
      usable: !!t.bcp47 && !t.isNoneTrack && !t.isForcedNarrative && !t.isImageBased,
      isImageBased: !!t.isImageBased,
      url: null, // looked up only when the track is loaded (trackUrl): the search is far too slow to poll
    };
  }

  /** Sleep helper. */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const handlers = {
    /**
     * Player readiness, movie id and subtitle tracks. Polled every 1.5 s, so it must stay cheap: it never
     * runs timedTextUrls(), whose walk over Netflix's player state froze the page (laggy drags in the popup).
     */
    info() {
      const p = player();
      if (!p) return { ready: false };
      let currentId = null;
      try { currentId = (p.getTimedTextTrack() || {}).trackId || null; } catch (e) { /* optional */ }
      const tracks = (p.getTimedTextTrackList() || []).map((t) => describeTrack(t, currentId));
      let title = '';
      try {
        title = getAPI().getVideoMetadataByVideoId(p.getMovieId()).getCurrentVideo().getTitle() || '';
      } catch (e) { /* optional */ }
      return { ready: true, mediaKey: String(p.getMovieId()), title, tracks, drm: currentDrm };
    },

    /** Get a download URL for a track, briefly switching Netflix to it if Netflix hasn't fetched it yet. */
    async trackUrl({ id }) {
      let url = timedTextUrls().get(id);
      if (url) return url;
      const p = player();
      if (!p) throw new Error('Netflix player not ready');
      const track = (p.getTimedTextTrackList() || []).find((t) => t.trackId === id);
      if (!track) throw new Error('Subtitle track not found');
      const previous = p.getTimedTextTrack();
      try {
        await p.setTimedTextTrack(track);
        for (let i = 0; i < 50 && !url; i++) {
          await sleep(200);
          url = timedTextUrls().get(id);
        }
      } finally {
        if (previous) {
          try { await p.setTimedTextTrack(previous); } catch (e) { /* ignore */ }
        }
      }
      if (!url) throw new Error('Netflix did not provide a URL for that subtitle track');
      return url;
    },

    /** Seek using Netflix's API (setting video.currentTime directly crashes the Netflix player). */
    async seek({ seconds }) {
      const p = player();
      if (!p) throw new Error('Netflix player not ready');
      await Promise.resolve(p.seek(Math.max(0, Math.round(seconds * 1000))));
      return true;
    },

    /** Resume playback. */
    play() { const p = player(); if (p) p.play(); return true; },

    /** Pause playback. */
    pause() { const p = player(); if (p) p.pause(); return true; },
  };

  document.addEventListener('manapua:page-request', async (e) => {
    let req;
    try { req = JSON.parse(e.detail); } catch (err) { return; }
    /** Send the result of this request back to the isolated world. */
    const reply = (payload) => document.dispatchEvent(new CustomEvent('manapua:page-response', {
      detail: JSON.stringify({ id: req.id, ...payload }),
    }));
    const fn = handlers[req.method];
    if (!fn) { reply({ error: 'Unknown page method ' + req.method }); return; }
    try {
      reply({ result: await fn(req.args || {}) });
    } catch (err) {
      reply({ error: String((err && err.message) || err) });
    }
  });
})();
