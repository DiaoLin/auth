(() => {
  'use strict';
  // Safe stub: previous DOM-observer integration caused freezes.
  // Blob interception hooks kept minimal for future source-level integration.
  const params = new URLSearchParams(location.search);
  const embed = params.get('embed') === '1' || params.get('embed') === 'true';
  if (embed) document.documentElement.classList.add('phi-embed');

  const urlToBlob = new Map();
  const origCreateObjectURL = URL.createObjectURL.bind(URL);
  const origRevokeObjectURL = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = function (obj) {
    const url = origCreateObjectURL(obj);
    try { if (obj instanceof Blob) urlToBlob.set(url, obj); } catch (_) {}
    return url;
  };
  URL.revokeObjectURL = function (url) {
    urlToBlob.delete(url);
    return origRevokeObjectURL(url);
  };
  console.log('[phi-integrate] safe mode (no DOM patch)');
})();
