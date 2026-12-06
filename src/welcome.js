/* Welcome page, opened once when Manapua is installed. */
'use strict';

// TODO: replace with the real video guide once it's published.
const GUIDE_VIDEO_URL = 'https://www.youtube.com/watch?v=PLACEHOLDER';

/** Point every "video guide" link at the video, and make the chrome:// link work (pages can't follow those). */
function initWelcome() {
  for (const a of document.querySelectorAll('a.video-guide')) a.href = GUIDE_VIDEO_URL;
  document.getElementById('shortcutsLink').addEventListener('click', (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  });
}

initWelcome();
