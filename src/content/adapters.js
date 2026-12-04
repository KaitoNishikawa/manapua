/* Site adapters: a common interface over Netflix and YouTube for the UI and recorder. */
/* global MP */
'use strict';

/**
 * Adapter interface:
 *   name, isWatchPage(), getVideo(), info() -> {ready, mediaKey, title, tracks[]},
 *   loadTrack(track) -> cues, seek(sec), play(), pause()
 */

MP.adapters = {
  netflix: {
    name: 'netflix',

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
      return MP.subs.parseAny(text);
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

    /** True on a YouTube watch page. */
    isWatchPage() { return location.pathname === '/watch'; },

    /** The main YouTube <video> element. */
    getVideo() { return document.querySelector('#movie_player video') || document.querySelector('video'); },

    /** Player info and caption tracks from the page script. */
    info() { return MP.pageCall('info', {}, 5000); },

    /** Get (capturing if needed) and parse a caption track. */
    async loadTrack(track) {
      const text = await MP.pageCall('trackText', { id: track.id }, 20000);
      return MP.subs.parseAny(text, { isAuto: !!track.isAuto });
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
