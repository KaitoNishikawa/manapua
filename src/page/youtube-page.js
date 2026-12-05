/* Runs in YouTube's page world. YouTube's caption endpoint now needs tokens only the player has, so
 * instead of fetching captions ourselves we record the responses to the player's own /api/timedtext requests. */
(() => {
  'use strict';

  /** videoId -> Array<{ lang, kind, text }> of captured caption files (newest last). */
  const captured = new Map();

  /** Store a captured caption response if it is an untranslated timedtext file with content. */
  function noteResponse(url, text) {
    try {
      const u = new URL(url, location.href);
      if (!u.pathname.includes('/api/timedtext') || !text || !text.trim()) return;
      if (u.searchParams.get('tlang')) return; // machine-translated track
      const videoId = u.searchParams.get('v');
      if (!videoId) return;
      const entry = { lang: u.searchParams.get('lang') || '', kind: u.searchParams.get('kind') || '', text };
      const list = captured.get(videoId) || [];
      captured.set(videoId, list.filter((x) => !(x.lang === entry.lang && x.kind === entry.kind)).concat(entry));
    } catch (e) { /* ignore */ }
  }

  const origFetch = window.fetch;
  /** fetch wrapper that copies timedtext responses. */
  window.fetch = function manapuaFetch(input, init) {
    const p = origFetch.apply(this, arguments);
    try {
      const url = typeof input === 'string' ? input : (input && input.url) || String(input);
      if (url.includes('/api/timedtext')) {
        p.then((r) => r.clone().text()).then((t) => noteResponse(url, t)).catch(() => {});
      }
    } catch (e) { /* ignore */ }
    return p;
  };

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  /** XHR open wrapper that remembers the URL. */
  XMLHttpRequest.prototype.open = function manapuaOpen(method, url) {
    this.__manapuaUrl = String(url);
    return origOpen.apply(this, arguments);
  };
  /** XHR send wrapper that copies timedtext responses. */
  XMLHttpRequest.prototype.send = function manapuaSend() {
    if (this.__manapuaUrl && this.__manapuaUrl.includes('/api/timedtext')) {
      this.addEventListener('load', () => {
        try {
          const t = (this.responseType === '' || this.responseType === 'text') ? this.responseText
            : (typeof this.response === 'string' ? this.response : JSON.stringify(this.response));
          noteResponse(this.responseURL || this.__manapuaUrl, t);
        } catch (e) { /* ignore */ }
      });
    }
    return origSend.apply(this, arguments);
  };

  /** The YouTube player element (exposes the player API). */
  function player() {
    return document.getElementById('movie_player');
  }

  /** Current video id according to the player. */
  function currentVideoId() {
    const p = player();
    try { return (p && p.getVideoData && p.getVideoData().video_id) || ''; } catch (e) { return ''; }
  }

  /** Readable label from a YouTube caption track's name object. */
  function trackName(t) {
    if (!t.name) return t.languageCode;
    if (t.name.simpleText) return t.name.simpleText;
    if (Array.isArray(t.name.runs)) return t.name.runs.map((r) => r.text).join('');
    return t.languageCode;
  }

  /** Sleep helper. */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** Find a captured caption file for the current video matching language and kind. */
  function findCaptured(lang, kind) {
    const list = captured.get(currentVideoId()) || [];
    return list.find((x) => x.lang === lang && x.kind === kind);
  }

  const handlers = {
    /** Player readiness, video id and the caption track list. */
    info() {
      const p = player();
      const videoId = currentVideoId();
      if (!p || !videoId) return { ready: false };
      let tracks = [];
      try {
        const pr = p.getPlayerResponse();
        const list = (pr && pr.captions && pr.captions.playerCaptionsTracklistRenderer) || {};
        // YouTube's own default caption track for the video's (default) audio track, if it names one.
        const audio = (list.audioTracks || [])[list.defaultAudioTrackIndex || 0];
        const defaultIdx = audio && Number.isInteger(audio.defaultCaptionTrackIndex) ? audio.defaultCaptionTrackIndex : -1;
        tracks = (list.captionTracks || []).map((t, i) => ({
          isDefault: i === defaultIdx,
          id: `${t.languageCode}|${t.kind || ''}`,
          language: (t.languageCode || '').toLowerCase(),
          label: trackName(t), // YouTube's own name, as-is (it already says "(auto-generated)" where relevant)
          isCC: false,
          isAuto: t.kind === 'asr',
          usable: true,
          url: null,
        }));
      } catch (e) { /* no captions */ }
      let title = '';
      try { title = p.getVideoData().title || ''; } catch (e) { /* optional */ }
      return { ready: true, mediaKey: videoId, title, tracks };
    },

    /**
     * Return the caption file text for a track. If YouTube hasn't downloaded it yet, briefly switch the player's
     * captions to that track so it does, then put the player's captions back exactly as the user had them
     * (Manapua never leaves YouTube's own subtitles changed).
     */
    async trackText({ id }) {
      const [lang, kind] = id.split('|');
      let hit = findCaptured(lang, kind);
      if (hit) return hit.text;
      const p = player();
      if (!p) throw new Error('YouTube player not ready');
      let previous = null; // the user's caption track, or null/empty when captions were off
      try { previous = p.getOption('captions', 'track'); } catch (e) { /* captions module not loaded: off */ }
      const wasOn = !!(previous && previous.languageCode);
      try { p.loadModule('captions'); } catch (e) { /* ignore */ }
      let trackObj = null;
      try {
        const list = p.getOption('captions', 'tracklist') || [];
        trackObj = list.find((t) => t.languageCode === lang && ((t.kind || '') === kind))
          || list.find((t) => t.languageCode === lang) || null;
      } catch (e) { /* ignore */ }
      try {
        try { p.setOption('captions', 'track', trackObj || { languageCode: lang }); } catch (e) { /* ignore */ }
        for (let i = 0; i < 50 && !hit; i++) {
          await sleep(200);
          hit = findCaptured(lang, kind) || (kind === '' ? null : findCaptured(lang, ''));
        }
      } finally {
        try {
          if (wasOn) p.setOption('captions', 'track', previous);
          else {
            p.setOption('captions', 'track', {});
            p.unloadModule('captions');
          }
        } catch (e) { /* ignore */ }
      }
      if (!hit) {
        throw new Error('Could not get captions. Turn on captions (CC button) in YouTube, choose this language, then reload the track.');
      }
      return hit.text;
    },

    /** Seek the player. */
    seek({ seconds }) { const p = player(); if (p) p.seekTo(Math.max(0, seconds), true); return true; },

    /** Resume playback. */
    play() { const p = player(); if (p) p.playVideo(); return true; },

    /** Pause playback. */
    pause() { const p = player(); if (p) p.pauseVideo(); return true; },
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
