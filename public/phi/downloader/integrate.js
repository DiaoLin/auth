(() => {
  'use strict';

  const params = new URLSearchParams(location.search);
  const embed = params.get('embed') === '1' || params.get('embed') === 'true';
  if (embed) document.documentElement.classList.add('phi-embed');

  const helperStyle = document.createElement('style');
  helperStyle.textContent = `
    @keyframes phiSpin { to { transform: rotate(360deg); } }
    .phi-dl-btn{display:inline-flex;align-items:center;justify-content:center;gap:10px;border-radius:10px;padding:0 16px;min-height:48px;border:1px solid rgba(255,255,255,.18);background:rgba(18,22,30,.92);color:#e2e8f0;font-weight:600;font-size:14px;cursor:pointer;font-family:inherit}
    .phi-dl-btn:hover{background:rgba(255,255,255,.06)}
  `;
  (document.head || document.documentElement).appendChild(helperStyle);

  // --- blob capture (no DOM observation) ---
  let playArmed = false;
  let playTimer = null;
  const armPlay = () => {
    playArmed = true;
    clearTimeout(playTimer);
    playTimer = setTimeout(() => { playArmed = false; }, 120000);
  };
  const disarmPlay = () => { playArmed = false; clearTimeout(playTimer); playTimer = null; };

  const urlToBlob = new Map();
  const origCreateObjectURL = URL.createObjectURL.bind(URL);
  const origRevokeObjectURL = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = function (obj) {
    const url = origCreateObjectURL(obj);
    try { if (obj instanceof Blob) urlToBlob.set(url, obj); } catch (_) {}
    return url;
  };
  URL.revokeObjectURL = function (url) {
    if (playArmed && urlToBlob.has(url)) {
      setTimeout(() => { urlToBlob.delete(url); origRevokeObjectURL(url); }, 30000);
      return;
    }
    urlToBlob.delete(url);
    return origRevokeObjectURL(url);
  };

  function guessFilename() {
    const el = document.querySelector('h2.truncate');
    const name = el ? (el.textContent || '').trim() : 'chart';
    return (name.replace(/[\\/:*?"<>|]+/g, '_') || 'chart') + '.pez';
  }

  function handlePlayBlob(blob, filename) {
    if (!playArmed) return false;
    disarmPlay();
    if (!blob) return false;
    import('../chart-library.js').then(({ sendChartToSimulator }) =>
      sendChartToSimulator(blob, filename || guessFilename(), embed && window.parent !== window)
    ).catch(error => alert(`无法导入谱面：${error.message || error}`));
    return true;
  }

  // Intercept anchor clicks (FileSaver)
  const origClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function (...args) {
    try {
      if (playArmed && this.download) {
        const href = this.href || '';
        const blob = urlToBlob.get(href);
        if (blob) { handlePlayBlob(blob, this.download || guessFilename()); return; }
        if (href.startsWith('blob:')) {
          fetch(href).then(r => r.blob()).then(b => handlePlayBlob(b, this.download || guessFilename())).catch(() => { disarmPlay(); origClick.apply(this, args); });
          return;
        }
      }
    } catch (e) { console.error('[phi-integrate] click intercept error', e); }
    return origClick.apply(this, args);
  };

  const origDispatch = HTMLAnchorElement.prototype.dispatchEvent;
  HTMLAnchorElement.prototype.dispatchEvent = function (evt, ...rest) {
    try {
      if (playArmed && this.download && evt && String(evt.type).toLowerCase() === 'click') {
        const href = this.href || '';
        const blob = urlToBlob.get(href);
        if (blob) { handlePlayBlob(blob, this.download || guessFilename()); return true; }
        if (href.startsWith('blob:')) {
          fetch(href).then(r => r.blob()).then(b => handlePlayBlob(b, this.download || guessFilename())).catch(() => { disarmPlay(); origDispatch.call(this, evt, ...rest); });
          return true;
        }
      }
    } catch (e) { console.error('[phi-integrate] dispatch intercept error', e); }
    return origDispatch.call(this, evt, ...rest);
  };

  // Arm play mode when user clicks the (patched) export button.
  // Capture phase, no DOM mutation.
  document.addEventListener('click', (e) => {
    try {
      const btn = e.target && e.target.closest ? e.target.closest('button') : null;
      if (!btn) return;
      if (btn.dataset && btn.dataset.phiDl === '1') { disarmPlay(); return; } // explicit download
      if (!e.isTrusted) return; // ignore programmatic clicks
      const t = (btn.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t) return;
      // Only arm for the chart export/play button (has difficulty like [EZ])
      if ((t.includes('导入') || t.includes('前往游玩')) && (t.includes('[') || t.includes('谱面'))) {
        armPlay();
      }
    } catch (_) {}
  }, true);

  // Add a plain download button next to the export button (standalone mode only)
  // No MutationObserver: just a few delayed attempts.
  function tryAddDownloadButton() {
    if (embed) return; // in embedded mode, import is the action
    if (document.querySelector('[data-phi-dl="1"]')) return;
    const buttons = Array.from(document.querySelectorAll('button'));
    const exportBtn = buttons.find(b => {
      const t = (b.textContent || '').replace(/\s+/g, ' ').trim();
      return (t.includes('前往游玩') || t.includes('导入')) && (t.includes('[') || t.includes('谱面'));
    });
    if (!exportBtn) return;
    const dl = document.createElement('button');
    dl.type = 'button';
    dl.className = 'phi-dl-btn';
    dl.dataset.phiDl = '1';
    dl.textContent = '下载谱面';
    dl.title = '下载谱面包（不跳转）';
    dl.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      disarmPlay();
      // click original export button; our capture listener will see phiDl and disarm
      exportBtn.click();
    });
    // insert after exportBtn
    exportBtn.style.flex = '1 1 0%';
    const parent = exportBtn.parentNode;
    if (parent) {
      const wrap = document.createElement('div');
      wrap.style.display = 'flex';
      wrap.style.gap = '10px';
      wrap.style.width = '100%';
      wrap.style.alignItems = 'stretch';
      parent.insertBefore(wrap, exportBtn);
      wrap.appendChild(exportBtn);
      wrap.appendChild(dl);
    }
  }

  [1500, 2500, 4000, 6000].forEach(ms => setTimeout(tryAddDownloadButton, ms));
  document.addEventListener('click', () => { setTimeout(tryAddDownloadButton, 500); }, true);

  window.__phiDownloaderIntegrate = { armPlay, disarmPlay, version: 4 };
  console.log('[phi-integrate] safe hook active (no DOM observer)');
})();
