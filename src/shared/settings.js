/* Shared settings: loaded by the service worker (importScripts), the options page and the content scripts. */
/* global chrome */

/** Default settings. Any note type with the sentence and audio fields works; there is no note-type setting. */
const MANAPUA_DEFAULTS = {
  enabled: true, // the toolbar popup's On/Off switch: off hides everything Manapua adds to the page
  ankiUrl: 'http://127.0.0.1:8765',
  ankiApiKey: '',
  watchDeck: 'yomi',
  sentenceField: 'sentence',
  audioField: 'audio',
  padBefore: 0.25,
  padAfter: 0.25,
  mp3Bitrate: 128,
  netflixCapture: 'auto', // 'auto' = system audio only when Netflix plays via Media Foundation; 'tab' | 'system' to force
  subtitleLanguage: 'ja',
  preferClosedCaptions: false,
  overlayEnabled: true, // last 字 choice: the starting state for new tabs (each tab then keeps its own)
  overlayBackground: true, // dark box behind Manapua's subtitles
  overlayBackgroundOpacity: 60, // percent
  overlayScale: 1,
};

/** Load settings from chrome.storage.sync, filling in defaults. */
function manapuaLoadSettings() {
  return chrome.storage.sync.get(MANAPUA_DEFAULTS);
}

/** Save a partial settings object to chrome.storage.sync. */
function manapuaSaveSettings(partial) {
  return chrome.storage.sync.set(partial);
}
