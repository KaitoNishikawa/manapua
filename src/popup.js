/* Toolbar popup: On/Off switch and links to the settings page and the guide. Opening it on a Netflix tab also turns on
 * tab audio capture there (opening the popup counts as invoking the extension, which tabCapture requires). */
/* global chrome, manapuaLoadSettings, manapuaSaveSettings */
'use strict';

const toggle = document.getElementById('toggle');
const hint = document.getElementById('hint');

/** Show the switch in its on or off state. */
function renderToggle(enabled) {
  toggle.classList.toggle('off', !enabled);
  toggle.querySelector('.label').textContent = enabled ? 'On' : 'Off';
  hint.hidden = !enabled;
}

/** Load the current state, wire up the controls, and arm tab capture on Netflix. */
async function init() {
  const settings = await manapuaLoadSettings();
  let enabled = settings.enabled;
  renderToggle(enabled);

  toggle.addEventListener('click', async () => {
    enabled = !enabled;
    renderToggle(enabled);
    await manapuaSaveSettings({ enabled });
  });

  document.getElementById('settings').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });

  document.getElementById('guide').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/welcome.html') });
    window.close();
  });

  // Quietly turn on tab audio capture (unused when Netflix needs system audio; failures surface on the Record page).
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!enabled || !tab || !/^https:\/\/www\.netflix\.com\//.test(tab.url || '')) return;
  chrome.runtime.sendMessage({ type: 'popup-arm', tabId: tab.id }).catch(() => {});
}

init();
