/* Shared settings: loaded by the service worker (importScripts), the options page and the content scripts. */
/* global chrome */

/** Default settings. Matches the user's Yomitan card format (deck "yomi", note type "Basic  v2"). */
const MANAPUA_DEFAULTS = {
  ankiUrl: 'http://127.0.0.1:8765',
  ankiApiKey: '',
  watchDeck: 'yomi',
  sentenceField: 'sentence',
  audioField: 'audio',
  audioMode: 'append', // 'append' = after Yomitan's word audio, 'replace' = overwrite the field
  padBefore: 1.5,
  padAfter: 1.5,
  mp3Bitrate: 128,
  netflixCapture: 'auto', // 'auto' = system audio only when Netflix plays via Media Foundation; 'tab' | 'system' to force
  subtitleLanguage: 'ja',
  preferClosedCaptions: false,
  overlayEnabled: true,
  hideNativeSubs: true,
  overlayScale: 1,
  autoOpenOnNewCard: true,
};

/** Load settings from chrome.storage.sync, filling in defaults. */
function manapuaLoadSettings() {
  return chrome.storage.sync.get(MANAPUA_DEFAULTS);
}

/** Save a partial settings object to chrome.storage.sync. */
function manapuaSaveSettings(partial) {
  return chrome.storage.sync.set(partial);
}
