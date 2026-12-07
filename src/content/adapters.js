/* Site adapters: a common interface over Netflix and YouTube for the UI and recorder. */
/* global MP */
'use strict';

/**
 * Adapter interface:
 *   name, isWatchPage(), getVideo(), info() -> {ready, mediaKey, title, tracks[]},
 *   loadTrack(track) -> cues, seek(sec), play(), pause(),
 *   controls() -> { found, visible, top, fabTop?, fabAvoid? } for the player's progress bar (top = its
 *                 client y), used to mirror the player's controls (Mine button) and lift the subtitles above
 *                 them. fabTop, if given, is where the Mine button must stay above instead (other player
 *                 buttons over the bar); fabAvoid lists client rects the Mine button must move left of.
 */

/** Visibility of an element including faded ancestors: { found, visible, top }. */
MP.controlsState = function controlsState(el) {
  if (!el) return { found: false, visible: false, top: null };
  const rect = el.getBoundingClientRect();
  if (!rect.height || !rect.width) return { found: true, visible: false, top: null };
  let opacity = 1;
  for (let n = el, depth = 0; n && n.nodeType === Node.ELEMENT_NODE && depth < 30; n = n.parentElement, depth++) {
    const cs = getComputedStyle(n);
    if (cs.display === 'none' || cs.visibility === 'hidden') return { found: true, visible: false, top: null };
    opacity *= parseFloat(cs.opacity);
    if (opacity < 0.5) return { found: true, visible: false, top: null };
  }
  return { found: true, visible: true, top: rect.top };
};

MP.adapters = {
  netflix: {
    name: 'netflix',
    // The Mine button sits just above the progress bar. (A fixed fraction of the video height doesn't work:
    // Netflix's controls don't grow with the player, so in fullscreen the button floated far above them.)
    fabAboveControls: true,

    /** True on a Netflix playback page. */
    isWatchPage() { return location.pathname.startsWith('/watch'); },

    /** The Netflix <video> element. */
    getVideo() { return document.querySelector('video'); },

    /** Player info and subtitle tracks from the page script. */
    info() { return MP.pageCall('info', {}, 5000); },

    /** Download and parse a subtitle track. */
    async loadTrack(track) {
      const url = track.url || await MP.pageCall('trackUrl', { id: track.id }, 15000);
      const text = await MP.bg('fetch-text', { url });
      return MP.subs.parseAny(text, { lang: track.language });
    },

    /** Netflix only mounts the timeline while its controls are showing. */
    controls() {
      return MP.controlsState(document.querySelector('[data-uia="timeline-bar"], [data-uia="timeline"]'));
    },

    /** Seek via Netflix's player API. */
    seek(seconds) { return MP.pageCall('seek', { seconds }); },

    /** Resume playback. */
    play() { return MP.pageCall('play'); },

    /** Pause playback. */
    pause() { return MP.pageCall('pause'); },
  },

  youtube: {
    name: 'youtube',
    // The Mine button sits just above the progress bar (or above the fullscreen quick-action buttons).
    fabAboveControls: true,
    // Subtitle gap above the video's bottom edge (fraction of video height) while the controls are hidden,
    // matching where YouTube's own captions sit. Netflix uses the default in ui.js.
    subsBottom: 0.03,

    /** The whole player box (wider than the video for portrait videos); the Mine button sits in its corner. */
    playerEl() { return document.getElementById('movie_player'); },

    // The subtitle overlay uses the same font as YouTube's own captions (their default font, at normal weight),
    // so digits and Japanese come from matching fonts instead of Roboto digits next to Yu Gothic kana.
    subtitleFont: '"YouTube Noto", Roboto, Arial, Helvetica, Verdana, "PT Sans Caption", sans-serif',

    /** True on a YouTube watch page. */
    isWatchPage() { return location.pathname === '/watch'; },

    /** The main YouTube <video> element. */
    getVideo() { return document.querySelector('#movie_player video') || document.querySelector('video'); },

    /** Player info and caption tracks from the page script. */
    info() { return MP.pageCall('info', {}, 5000); },

    /** Get (capturing if needed) and parse a caption track. */
    async loadTrack(track) {
      const text = await MP.pageCall('trackText', { id: track.id }, 20000);
      return MP.subs.parseAny(text, { isAuto: !!track.isAuto, lang: track.language });
    },

    /**
     * YouTube marks hidden controls with .ytp-autohide on the player. In fullscreen YouTube also shows a row
     * of quick actions (like, dislike, comment, share) above the progress bar's right end, so the Mine
     * button goes above those. Some channels put a round watermark (their logo, with a Subscribe button on
     * hover) in the bottom-right corner; the Mine button moves left of it.
     */
    controls() {
      const p = document.getElementById('movie_player');
      const bar = p && (p.querySelector('.ytp-progress-bar-container') || p.querySelector('.ytp-chrome-bottom'));
      if (!bar) return { found: false, visible: false, top: null };
      if (p.classList.contains('ytp-autohide')) return { found: true, visible: false, top: null };
      const state = MP.controlsState(bar);
      if (!state.visible) return state;
      const quick = p.querySelector('.ytp-fullscreen-quick-actions');
      if (quick) {
        const q = quick.getBoundingClientRect();
        if (q.width && q.height && q.top < state.top) state.fabTop = q.top;
      }
      const brand = p.querySelector('.iv-branding .branding-img') || p.querySelector('.iv-branding');
      if (brand && MP.controlsState(brand).visible) state.fabAvoid = [brand.getBoundingClientRect()];
      return state;
    },

    /** Seek the YouTube player. */
    seek(seconds) { return MP.pageCall('seek', { seconds }); },

    /** Resume playback. */
    play() { return MP.pageCall('play'); },

    /** Pause playback. */
    pause() { return MP.pageCall('pause'); },
  },
};

/** The adapter for the current site, or null. */
MP.currentAdapter = function currentAdapter() {
  if (location.hostname === 'www.netflix.com') return MP.adapters.netflix;
  if (location.hostname === 'www.youtube.com') return MP.adapters.youtube;
  return null;
};
