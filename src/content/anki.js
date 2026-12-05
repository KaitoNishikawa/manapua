/* Anki side: detect notes Yomitan just added, and update their sentence/audio fields. */
/* global MP */
'use strict';

MP.anki = {};

/** Invoke an AnkiConnect action through the service worker. */
MP.anki.invoke = function invoke(action, params = {}) {
  return MP.bg('anki', { action, params });
};

/** AnkiConnect search query for notes added in the last `days` days (in the watched deck, if any). */
function mpRecentQuery(deck, days) {
  const deckPart = deck ? `"deck:${deck.replace(/"/g, '\\"')}" ` : '';
  return `${deckPart}added:${days}`;
}

/** Id of the newest note in the watched deck added within `days` days, or 0. Note ids are creation timestamps. */
MP.anki.latestNoteId = async function latestNoteId(deck, days = 1) {
  const ids = await MP.anki.invoke('findNotes', { query: mpRecentQuery(deck, days) });
  return ids.length ? Math.max(...ids) : 0;
};

/** notesInfo for one note, or null if it no longer exists. */
MP.anki.noteInfo = async function noteInfo(id) {
  const [info] = await MP.anki.invoke('notesInfo', { notes: [id] });
  return info && info.noteId ? info : null;
};

/**
 * Short plain-text label for a note: first field plus its reading, e.g. 顔（かお）. [sound:…] tags and HTML
 * are stripped, furigana (<ruby>顔<rt>かお</rt></ruby>) is read as its reading, and long labels end in "…".
 */
MP.anki.noteLabel = function noteLabel(info, maxLength = 28) {
  /** Parse field HTML (minus sound tags) into a detached body element. */
  const toBody = (h) => new DOMParser().parseFromString(`<body>${h.replace(/\[sound:[^\]]*\]/g, '')}</body>`, 'text/html').body;
  const fields = Object.entries(info.fields).sort((a, b) => a[1].order - b[1].order);
  const firstBody = fields.length ? toBody(fields[0][1].value) : null;
  if (firstBody) firstBody.querySelectorAll('rt, rp').forEach((n) => n.remove());
  const first = firstBody ? firstBody.textContent.trim() : `note ${info.noteId}`;
  let reading = '';
  if (info.fields.reading) {
    const body = toBody(info.fields.reading.value);
    for (const ruby of body.querySelectorAll('ruby')) {
      const rt = ruby.querySelector('rt');
      if (rt) ruby.replaceWith(rt.textContent);
    }
    body.querySelectorAll('rp').forEach((n) => n.remove());
    reading = body.textContent.trim();
  }
  let label = reading && reading !== first ? `${first}（${reading}）` : first;
  if (label.length > maxLength) label = `${label.slice(0, maxLength - 1)}…`;
  return label;
};

/**
 * Compute the updated field values for a note. Returns { fields: {name: newValue}, all: {name: value} }.
 * Throws a helpful error if the configured field names don't exist on the note type.
 */
MP.anki.computeFields = function computeFields(info, settings, sentence, filename) {
  const names = Object.keys(info.fields);
  for (const f of [settings.sentenceField, settings.audioField]) {
    if (f && !names.includes(f)) {
      throw new Error(`Field "${f}" isn't on note type "${info.modelName}". Fields: ${names.join(', ')}. Fix it in Manapua's options.`);
    }
  }
  const fields = {};
  if (settings.sentenceField) fields[settings.sentenceField] = MP.escapeHtml(sentence);
  if (settings.audioField && filename) { // no filename = audio step skipped; leave the audio field alone
    const current = info.fields[settings.audioField].value;
    // Swap out any earlier Manapua clip and add the new one; anything else in the field is kept.
    const withoutOld = current.replace(/\[sound:manapua_[^\]]*\]/g, '');
    fields[settings.audioField] = `${withoutOld}[sound:${filename}]`;
  }
  const all = {};
  for (const [name, f] of Object.entries(info.fields).sort((a, b) => a[1].order - b[1].order)) {
    all[name] = name in fields ? fields[name] : f.value;
  }
  return { fields, all };
};

/**
 * Upload the clip (if any) and write the sentence/audio fields. Re-reads the note first so concurrent edits
 * aren't lost. Pass filename/mp3Bytes as null when the audio step was skipped.
 */
MP.anki.applyToNote = async function applyToNote(noteId, settings, sentence, filename, mp3Bytes) {
  const fresh = await MP.anki.noteInfo(noteId);
  if (!fresh) throw new Error('That card no longer exists in Anki.');
  const { fields } = MP.anki.computeFields(fresh, settings, sentence, filename);
  if (filename && mp3Bytes) await MP.anki.invoke('storeMediaFile', { filename, data: MP.bytesToBase64(mp3Bytes) });
  await MP.anki.invoke('updateNoteFields', { note: { id: noteId, fields } });
  return fresh;
};

/** Fetch a media file from Anki's collection as bytes (for preview playback). */
MP.anki.mediaBytes = async function mediaBytes(filename) {
  const b64 = await MP.anki.invoke('retrieveMediaFile', { filename });
  if (!b64) throw new Error(`Media file ${filename} not found`);
  return MP.base64ToBytes(b64);
};

/** Delete a note (used by "Discard card"). */
MP.anki.deleteNote = function deleteNote(noteId) {
  return MP.anki.invoke('deleteNotes', { notes: [noteId] });
};

/**
 * Polls Anki for notes added after it started watching. onNewNote(noteId) fires for each newer note;
 * onStatus(ok, error) reports connectivity.
 */
MP.anki.Watcher = class Watcher {
  /** Set up the watcher; call start() to begin polling. */
  constructor({ getSettings, shouldPoll, onNewNote, onStatus }) {
    this.getSettings = getSettings;
    this.shouldPoll = shouldPoll;
    this.onNewNote = onNewNote;
    this.onStatus = onStatus;
    this.baseline = null;
    this.deck = null;
    this.timer = null;
  }

  /** Begin polling. */
  start() { this._schedule(500); }

  /** Forget the baseline: only notes added after the next poll count as new. Polls right away. */
  reset() {
    this.baseline = null;
    this._schedule(0);
  }

  /** Schedule the next poll. */
  _schedule(ms) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this._poll(), ms);
  }

  /** One poll: compare the newest note id to the baseline. */
  async _poll() {
    if (!this.shouldPoll()) { this._schedule(1500); return; }
    const deck = this.getSettings().watchDeck;
    try {
      if (deck !== this.deck) { this.deck = deck; this.baseline = null; }
      const latest = await MP.anki.latestNoteId(deck, 1);
      this.onStatus(true, null);
      if (this.baseline === null) this.baseline = latest;
      else if (latest > this.baseline) {
        this.baseline = latest;
        this.onNewNote(latest);
      }
      this._schedule(1500);
    } catch (e) {
      this.onStatus(false, e.message);
      this._schedule(5000);
    }
  }
};
