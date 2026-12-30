const DTEK_URL = 'https://www.dtek-dnem.com.ua/ua/shutdowns';

function encodePayloadHash(obj) {
  const json = JSON.stringify(obj);
  const b64 = btoa(unescape(encodeURIComponent(json)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return '#dtek=' + b64;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  if (msg.type === 'START_DTEK_CHECK' && msg.payload) {
    const req = {
      ...msg.payload,
      appTabId: sender.tab?.id || null,
      createdAt: Date.now(),
    };
    chrome.storage.local.set({ pendingDtek: req }, () => {
      chrome.tabs.create({ url: DTEK_URL, active: true }, () => {
        sendResponse({ ok: true });
      });
    });
    return true;
  }

  if (msg.type === 'DTEK_RESULT' && msg.payload) {
    chrome.storage.local.get(['pendingDtek'], ({ pendingDtek }) => {
      const appTabId = pendingDtek?.appTabId;
      const returnUrl = pendingDtek?.returnUrl || 'https://moye-svitlo.vercel.app/';
      const fullPayload = {
        ...msg.payload,
        placeId: msg.payload.placeId || pendingDtek?.placeId || '',
        source: 'ext',
      };
      chrome.storage.local.remove('pendingDtek');

      if (appTabId != null) {
        chrome.tabs.sendMessage(appTabId, { type: 'DELIVER_DTEK_RESULT', payload: fullPayload }, () => {
          if (chrome.runtime.lastError) {
            chrome.tabs.create({ url: returnUrl + encodePayloadHash(fullPayload), active: true });
          } else {
            chrome.tabs.update(appTabId, { active: true }).catch(() => {});
          }
          sendResponse({ ok: true });
        });
      } else {
        chrome.tabs.create({ url: returnUrl + encodePayloadHash(fullPayload), active: true });
        sendResponse({ ok: true });
      }
    });
    return true;
  }

  return false;
});
