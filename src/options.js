/* manapua options page. */
/* global chrome, MANAPUA_DEFAULTS, manapuaLoadSettings, manapuaSaveSettings */
'use strict';

/** Fill the form from stored settings. */
async function loadForm() {
  const s = await manapuaLoadSettings();
  for (const [key, def] of Object.entries(MANAPUA_DEFAULTS)) {
    const input = document.getElementById(key);
    if (!input) continue;
    if (typeof def === 'boolean') input.checked = !!s[key];
    else input.value = s[key];
  }
}

/** Read the form into a settings object (numbers parsed, booleans from checkboxes). */
function readForm() {
  const out = {};
  for (const [key, def] of Object.entries(MANAPUA_DEFAULTS)) {
    const input = document.getElementById(key);
    if (!input) continue;
    if (typeof def === 'boolean') out[key] = input.checked;
    else if (typeof def === 'number') {
      const n = parseFloat(input.value);
      out[key] = Number.isFinite(n) ? n : def;
    } else out[key] = input.value.trim();
  }
  return out;
}

/** Send an AnkiConnect call through the service worker. */
function anki(action, params = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type: 'anki', action, params }, (res) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else if (!res || !res.ok) reject(new Error(res ? res.error : 'No response'));
      else resolve(res.result);
    });
  });
}

/** Save, then check the connection and show the watched deck's newest note's fields. */
async function testConnection() {
  const out = document.getElementById('testOut');
  out.hidden = false;
  out.textContent = 'Testing… (Anki may ask you to allow Manapua)';
  await manapuaSaveSettings(readForm());
  const s = await manapuaLoadSettings();
  try {
    const version = await anki('version');
    const decks = await anki('deckNames');
    const lines = [`Connected to AnkiConnect v${version}.`];
    lines.push(decks.includes(s.watchDeck) ? `Deck "${s.watchDeck}" found.` : `Deck "${s.watchDeck}" NOT found. Decks: ${decks.join(', ')}`);
    const ids = await anki('findNotes', { query: `"deck:${s.watchDeck}"` });
    if (ids.length) {
      const [info] = await anki('notesInfo', { notes: [Math.max(...ids)] });
      const names = Object.keys(info.fields);
      lines.push(`Newest note type: "${info.modelName}", fields: ${names.join(', ')}`);
      for (const f of [s.sentenceField, s.audioField]) {
        lines.push(names.includes(f) ? `Field "${f}" OK.` : `Field "${f}" is NOT on that note type.`);
      }
    }
    out.textContent = lines.join('\n');
  } catch (e) {
    out.textContent = `Error: ${e.message}`;
  }
}

document.getElementById('save').addEventListener('click', async () => {
  await manapuaSaveSettings(readForm());
  const saved = document.getElementById('saved');
  saved.textContent = 'Saved.';
  setTimeout(() => { saved.textContent = ''; }, 2000);
});
document.getElementById('test').addEventListener('click', testConnection);
// chrome:// pages can't be opened by following a normal link, but an extension can open them in a tab.
document.getElementById('shortcutsLink').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});
loadForm();
