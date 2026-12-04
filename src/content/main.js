/* manapua bootstrap: load settings, start the UI, media polling and the Anki watcher. */
/* global MP, chrome, manapuaLoadSettings, manapuaSaveSettings */
'use strict';

/** Persist a partial settings change. */
MP.saveSetting = function saveSetting(partial) {
  manapuaSaveSettings(partial).catch(() => {});
};

/** Start manapua on this page. */
async function manapuaMain() {
  const adapter = MP.currentAdapter();
  if (!adapter) return;
  const settings = await manapuaLoadSettings();
  const app = new MP.App(adapter, settings);
  MP.app = app;

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'action-clicked') app.onActionClicked(msg);
  });

  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area === 'sync') app.onSettingsChanged(await manapuaLoadSettings());
  });

  /** Poll the player for title changes every 1.5 s. */
  const pollMedia = async () => {
    try { await app.pollMedia(); } catch (e) { /* retry next tick */ }
    setTimeout(pollMedia, 1500);
  };
  pollMedia();

  const watcher = new MP.anki.Watcher({
    getSettings: () => app.settings,
    shouldPoll: () => !document.hidden && adapter.isWatchPage(),
    onNewNote: (id) => app.onNewNote(id),
    onStatus: (ok, err) => app.setAnkiStatus(ok, err),
  });
  watcher.start();
}

manapuaMain();
