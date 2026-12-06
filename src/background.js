/* manapua service worker: AnkiConnect relay, subtitle fetch relay, and tab audio capture via an offscreen document. */
/* global chrome, importScripts, manapuaLoadSettings */
importScripts('shared/settings.js');

const SUPPORTED_URL = /^https:\/\/www\.(netflix|youtube)\.com\//;
let permissionPromise = null;

// ---------------------------------------------------------------- AnkiConnect

/** POST one AnkiConnect request and return its result, throwing on transport or API errors. */
async function ankiRaw(action, params, settings) {
  const body = { action, version: 6, params: params || {} };
  if (settings.ankiApiKey) body.key = settings.ankiApiKey;
  let res;
  try {
    res = await fetch(settings.ankiUrl, { method: 'POST', body: JSON.stringify(body) });
  } catch (e) {
    throw new Error('Can\'t reach Anki. Is Anki open with AnkiConnect installed?');
  }
  if (!res.ok) throw new Error(`AnkiConnect returned HTTP ${res.status} for ${action}`);
  const json = await res.json();
  if (json.error) throw new Error(`AnkiConnect ${action}: ${json.error}`);
  return json.result;
}

/** Ask AnkiConnect to trust this extension's origin once per worker lifetime (Anki may show a dialog). */
function ensureAnkiPermission(settings) {
  if (!permissionPromise) {
    permissionPromise = ankiRaw('requestPermission', {}, settings).then((r) => {
      if (!r || r.permission !== 'granted') {
        throw new Error('AnkiConnect refused Manapua. Accept the permission dialog in Anki, then retry.');
      }
      return r;
    });
    permissionPromise.catch(() => { permissionPromise = null; });
  }
  return permissionPromise;
}

/** Invoke an AnkiConnect action with the user's settings. */
async function anki(action, params) {
  const settings = await manapuaLoadSettings();
  await ensureAnkiPermission(settings);
  return ankiRaw(action, params, settings);
}

// ---------------------------------------------------------------- Offscreen / tab capture

/** Create the offscreen document that holds tab audio streams, if it doesn't exist yet. */
async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (contexts.length > 0) return;
  try {
    await chrome.offscreen.createDocument({
      url: 'src/offscreen.html',
      reasons: ['USER_MEDIA'],
      justification: 'Record the video tab\'s audio for flashcard clips.',
    });
  } catch (e) {
    if (!String(e.message).includes('single offscreen')) throw e;
  }
}

/** Send a command to the offscreen document and unwrap its {ok, result, error} reply. */
async function offscreen(type, payload) {
  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage({ target: 'offscreen', type, ...payload });
  if (!res) throw new Error('Offscreen document did not respond');
  if (!res.ok) throw new Error(res.error);
  return res.result;
}

/** Start capturing a tab's audio (needs the user to have invoked the extension on that tab). */
async function armTab(tabId) {
  const status = await offscreen('status', { tabId });
  if (status.armed) return { wasArmed: true };
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  await offscreen('arm', { tabId, streamId });
  return { wasArmed: false };
}

// Right-click the toolbar icon -> "Manapua settings". On a fresh install (not an update or reload), also open
// the welcome page with the guide.
chrome.runtime.onInstalled.addListener(({ reason }) => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'manapua-settings', title: 'Manapua Settings', contexts: ['action'] });
  });
  if (reason === chrome.runtime.OnInstalledReason.INSTALL) {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/welcome.html') });
  }
});
chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === 'manapua-settings') chrome.runtime.openOptionsPage();
});

// Alt+K: open the mining popup on the page (and turn on tab audio capture on Netflix). Left-clicking the
// toolbar icon opens src/popup.html instead, which arms capture through the 'popup-arm' handler below.
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'mine' || !tab || !tab.id || !SUPPORTED_URL.test(tab.url || '')) return;
  let armed = false;
  let wasArmed = false;
  let armError = null;
  // YouTube records straight from the <video> element, so only Netflix needs tab capture.
  if (/^https:\/\/www\.netflix\.com\//.test(tab.url || '')) {
    try {
      ({ wasArmed } = await armTab(tab.id));
      armed = true;
    } catch (e) {
      armError = String(e.message || e);
    }
  }
  chrome.tabs.sendMessage(tab.id, { type: 'action-clicked', armed, wasArmed, armError }).catch(() => {});
});

// ---------------------------------------------------------------- Message handlers

const handlers = {
  /** Relay an AnkiConnect call. */
  anki: (msg) => anki(msg.action, msg.params),

  /** Fetch a subtitle file (host permissions bypass CORS on Netflix's CDN). */
  'fetch-text': async (msg) => {
    const res = await fetch(msg.url, { credentials: 'omit' });
    if (!res.ok) throw new Error(`Subtitle download failed: HTTP ${res.status}`);
    return res.text();
  },

  /** Report whether the sender tab's audio is being captured. */
  'capture-status': (msg, sender) => offscreen('status', { tabId: sender.tab.id }),

  /** Start recording the sender tab's audio. */
  'rec-start': (msg, sender) => offscreen('rec-start', { tabId: sender.tab.id }),

  /** Stop recording and return the clip as base64 WebM/Opus. */
  'rec-stop': (msg, sender) => offscreen('rec-stop', { tabId: sender.tab.id }),

  /** Abort a recording without returning data. */
  'rec-cancel': (msg, sender) => offscreen('rec-cancel', { tabId: sender.tab.id }),

  /** Open the options page. */
  'open-options': () => chrome.runtime.openOptionsPage(),

  /** The toolbar popup opened on a Netflix tab: turn on tab audio capture and tell the page. */
  'popup-arm': async (msg) => {
    const result = await armTab(msg.tabId);
    chrome.tabs.sendMessage(msg.tabId, { type: 'capture-armed' }).catch(() => {});
    return result;
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen') return false;
  const handler = handlers[msg.type];
  if (!handler) return false;
  Promise.resolve()
    .then(() => handler(msg, sender))
    .then(
      (result) => sendResponse({ ok: true, result }),
      (err) => sendResponse({ ok: false, error: String((err && err.message) || err) }),
    );
  return true;
});
