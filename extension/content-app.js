// Міст між веб-застосунком «Моє світло» та фоновим скриптом розширення.
document.documentElement.dataset.msExt = '1';

const announce = () => {
  window.postMessage({ type: 'MOYE_SVITLO_EXT_READY' }, '*');
};
announce();
window.addEventListener('DOMContentLoaded', announce);
setTimeout(announce, 400);

window.addEventListener('message', (event) => {
  if (event.source !== window || !event.data || typeof event.data !== 'object') return;
  if (event.data.type === 'MOYE_SVITLO_CHECK_DTEK' && event.data.payload) {
    chrome.runtime.sendMessage({ type: 'START_DTEK_CHECK', payload: event.data.payload });
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'DELIVER_DTEK_RESULT' && msg.payload) {
    window.postMessage({ type: 'MOYE_SVITLO_DTEK_RESULT', payload: msg.payload }, '*');
  }
});
