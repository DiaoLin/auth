(() => {
  'use strict';

  // --- embed mode tweaks ---
  const params = new URLSearchParams(location.search);
  const embed = params.get('embed') === '1' || params.get('embed') === 'true';
  const PLAY_LABEL = embed ? '导入' : '前往游玩';
  const PLAY_ICON = embed
    ? '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:block"><path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M5 19h14"/></svg>'
    : '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="display:block"><polygon points="6,4 20,12 6,20"/></svg>';
  const SPINNER = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" style="display:block;animation:phiSpin 1s linear infinite"><circle cx="12" cy="12" r="9" opacity=".25"/><path d="M12 3a9 9 0 0 1 9 9"/></svg>';
  if (embed) {
    document.documentElement.classList.add('phi-embed');
    const style = document.createElement('style');
    style.textContent = `
      html.phi-embed, html.phi-embed body { background: #090b10 !important; }
    `;
    document.head.appendChild(style);
  }

  // inject helper styles
  const helperStyle = document.createElement('style');
  helperStyle.textContent = `
    @keyframes phiSpin { to { transform: rotate(360deg); } }
    .phi-play-overlay-btn {
      position: fixed;
      z-index: 9999;
      border: 0;
      border-radius: 10px;
      background: #22d3ee;
      color: #06141a;
      font-weight: 700;
      font-size: 15px;
      letter-spacing: .04em;
      display: none;
      align-items: center;
      justify-content: center;
      gap: 10px;
      cursor: pointer;
      box-shadow: 0 0 0 1px rgba(34,211,238,.35), 0 10px 28px rgba(34,211,238,.2);
      transition: background .15s ease, opacity .15s ease, transform .05s ease;
      padding: 0 16px;
      font-family: inherit;
    }
    .phi-play-overlay-btn:hover { filter: brightness(1.08); }
    .phi-play-overlay-btn[data-variant="secondary"]:hover { background: rgba(255,255,255,.08) !important; }
    .phi-play-overlay-btn:active { transform: translateY(1px); }
    .phi-play-overlay-btn[disabled] { opacity: .55; cursor: not-allowed; }
    .phi-play-overlay-btn .phi-play-icon { display:inline-flex; align-items:center; color:#06141a; }
    /* make patched download button look secondary */
    button[data-phi-export-secondary="1"] {
      background: rgba(9,11,16,.45) !important;
      color: #e2e8f0 !important;
      border: 1px solid rgba(255,255,255,.16) !important;
      box-shadow: none !important;
      flex: 0 0 auto !important;
    }
    button[data-phi-export-secondary="1"]:hover {
      background: rgba(255,255,255,.06) !important;
    }
  `;
  document.head.appendChild(helperStyle);

  // --- play mode interception ---
  let playArmed = false;
  let playTimer = null;
  const armPlay = () => {
    playArmed = true;
    clearTimeout(playTimer);
    playTimer = setTimeout(() => { playArmed = false; syncAll(); }, 120000);
  };
  const disarmPlay = () => { playArmed = false; clearTimeout(playTimer); playTimer = null; syncAll(); };

  // Map object URLs to blobs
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
    const name = el ? el.textContent.trim() : 'chart';
    return name.replace(/[\\/:*?"<>|]+/g, '_') + '.pez';
  }

  function openBlobInSimPhi(blob, filename) {
    const name = filename || guessFilename();
    const key = 'dl_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);

    const navigateToSimPhi = () => {
      const target = '../index.html?importblob=' + encodeURIComponent(key);
      window.location.href = target;
    };

    const storeAndGo = (value) => {
      const req = indexedDB.open('phi-import-bridge', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs');
      };
      req.onsuccess = () => {
        const db = req.result;
        try {
          const tx = db.transaction('blobs', 'readwrite');
          tx.objectStore('blobs').put(value, key);
          tx.oncomplete = () => { try { db.close(); } catch (_) {} navigateToSimPhi(); };
          tx.onerror = () => { disarmPlay(); alert('无法传递谱面到模拟器（存储失败）。'); };
        } catch (e) {
          disarmPlay(); alert('无法传递谱面到模拟器。');
        }
      };
      req.onerror = () => { disarmPlay(); alert('无法打开本地存储以传递谱面。'); };
    };

    // If inside an iframe, try posting the buffer to parent first (sim-phi bridge supports it).
    // Also store in IDB as fallback in case parent isn't sim-phi.
    const sendToParent = (buffer) => {
      try {
        if (window.parent && window.parent !== window) {
          window.parent.postMessage({ type: 'simphi-import', name, buffer }, '*');
          return true;
        }
      } catch (_) {}
      return false;
    };

    const handleBuffer = (buffer) => {
      const posted = sendToParent(buffer);
      if (posted) {
        // Parent may handle it; also store+navigate current frame as fallback after short delay
        // (if parent is sim-phi it will import; if not, navigating this frame is reasonable)
        // We avoid double-navigation: only navigate if we're not embedded as a sim-phi side panel.
        // Heuristic: if embed=1, assume host will handle; otherwise navigate.
        if (!embed) {
          // Not embedded but has parent (rare) - just navigate this frame
          storeAndGo({ name, buffer });
        }
        // In embed mode, rely on parent message; still store as fallback but don't force-navigate.
        if (embed) {
          // store fallback silently
          try {
            const req = indexedDB.open('phi-import-bridge', 1);
            req.onupgradeneeded = () => { const db=req.result; if(!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs'); };
            req.onsuccess = () => { const db=req.result; try { const tx=db.transaction('blobs','readwrite'); tx.objectStore('blobs').put({name,buffer}, key); tx.oncomplete=()=>{try{db.close();}catch(_){}}; } catch(_){ try{db.close();}catch(__){} } };
          } catch (_) {}
        }
        return;
      }
      storeAndGo({ name, buffer });
    };

    if (blob && typeof blob.arrayBuffer === 'function') {
      blob.arrayBuffer().then((buffer) => handleBuffer(buffer)).catch(() => storeAndGo({ name, blob }));
    } else {
      // No arrayBuffer(); try posting blob directly / store blob
      if (window.parent && window.parent !== window) {
        try { window.parent.postMessage({ type: 'simphi-import', name, blob }, '*'); if (embed) return; } catch (_) {}
      }
      storeAndGo({ name, blob });
    }
  }

  async function handlePlayBlob(blob, filename) {
    if (!playArmed) return false;
    disarmPlay();
    if (!blob) return false;
    try {
      openBlobInSimPhi(blob, filename || guessFilename());
      return true;
    } catch (e) {
      console.error('[phi-integrate] play handoff failed', e);
      alert('启动模拟器失败：' + (e && e.message ? e.message : e));
      return true;
    }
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
          fetch(href).then(r => r.blob()).then(b => handlePlayBlob(b, this.download || guessFilename()))
            .catch(() => { disarmPlay(); origClick.apply(this, args); });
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
          fetch(href).then(r => r.blob()).then(b => handlePlayBlob(b, this.download || guessFilename()))
            .catch(() => { disarmPlay(); origDispatch.call(this, evt, ...rest); });
          return true;
        }
      }
    } catch (e) { console.error('[phi-integrate] dispatch intercept error', e); }
    return origDispatch.call(this, evt, ...rest);
  };

  function wrapMsSave(name) {
    const fn = navigator[name];
    if (typeof fn !== 'function') return;
    navigator[name] = function (blob, filename) {
      if (playArmed && blob instanceof Blob) { handlePlayBlob(blob, filename || guessFilename()); return true; }
      return fn.call(this, blob, filename);
    };
  }
  wrapMsSave('msSaveOrOpenBlob');
  wrapMsSave('msSaveBlob');

  // --- UI overlay buttons (no React DOM mutation) ---
  const playBtn = document.createElement('button');
  playBtn.type = 'button';
  playBtn.className = 'phi-play-overlay-btn';
  playBtn.innerHTML = '<span class="phi-play-icon">' + PLAY_ICON + '</span><span>' + PLAY_LABEL + '</span>';
  playBtn.title = embed ? '导出谱面并导入到当前 sim-phi' : '导出谱面并跳转到 sim-phi 游玩';
  document.body.appendChild(playBtn);

  const dlBtn = document.createElement('button');
  dlBtn.type = 'button';
  dlBtn.className = 'phi-play-overlay-btn';
  dlBtn.dataset.variant = 'secondary';
  dlBtn.style.background = 'rgba(18,22,30,.92)';
  dlBtn.style.color = '#e2e8f0';
  dlBtn.style.border = '1px solid rgba(255,255,255,.18)';
  dlBtn.style.boxShadow = 'none';
  dlBtn.style.fontWeight = '600';
  dlBtn.style.fontSize = '14px';
  dlBtn.innerHTML = '<span class="phi-play-icon" style="color:#e2e8f0">' + DL_ICON + '</span><span>下载谱面</span>';
  dlBtn.title = '下载谱面包（PEZ/ZIP）';
  document.body.appendChild(dlBtn);

  let currentExportBtn = null;

  function isExportChartButton(btn) {
    if (!btn || btn === playBtn || btn === dlBtn) return false;
    const t = (btn.textContent || '').replace(/\s+/g, ' ').trim();
    return (t.includes('下载谱面') && (t.includes('[') || t.includes('谱面'))) || (t.includes('为 Phira / RPE 格式') && t.includes('导出'));
  }

  function findExportButton() {
    const buttons = Array.from(document.querySelectorAll('button'));
    const candidates = buttons.filter(isExportChartButton);
    if (!candidates.length) return null;
    for (const b of candidates) {
      const r = b.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return b;
    }
    return candidates[0];
  }

  function isExporting(btn) {
    if (!btn) return false;
    const t = btn.textContent || '';
    return t.includes('导出中');
  }

  function isActuallyVisible(btn, r) {
    if (!btn) return false;
    if (r.width <= 0 || r.height <= 0) return false;
    if (r.bottom < -8 || r.right < -8 || r.top > window.innerHeight + 8 || r.left > window.innerWidth + 8) return false;
    // If our overlays are already shown over this area, treat as visible.
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const topEl = document.elementFromPoint(cx, cy);
    if (!topEl) return true;
    if (topEl === btn || btn.contains(topEl) || topEl === playBtn || playBtn.contains(topEl) || topEl === dlBtn || dlBtn.contains(topEl)) return true;
    // If covered by another element (e.g. modal), still show overlays only when the button is in viewport
    // and looks interactive; better to show than to disappear.
    const style = window.getComputedStyle(btn);
    if (style.visibility === 'hidden' || style.display === 'none') return false;
    return true;
  }

  function syncAll() {
    const btn = findExportButton();
    currentExportBtn = btn;
    if (!btn) {
      playBtn.style.display = 'none';
      dlBtn.style.display = 'none';
      return;
    }

    const r = btn.getBoundingClientRect();
    // Only take over when the original button is actually visible on screen
    if (!isActuallyVisible(btn, r)) {
      playBtn.style.display = 'none';
      dlBtn.style.display = 'none';
      // restore original button in case it becomes visible later
      btn.style.removeProperty('opacity');
      btn.style.removeProperty('pointer-events');
      return;
    }

    // Hide the original button's content visually but keep it in layout
    btn.setAttribute('data-phi-export-secondary', '1');
    btn.classList.remove('export-glow');
    btn.style.setProperty('opacity', '0', 'important');
    btn.style.setProperty('pointer-events', 'none', 'important');

    const gap = 10;
    const totalW = r.width;
    const totalH = r.height;
    const top = r.top;
    const left = r.left;

    // Split: play is primary (larger), download is secondary (smaller) on the right
    let dlW = Math.max(140, Math.min(220, Math.floor(totalW * 0.36)));
    let playW = totalW - dlW - gap;
    if (playW < 160) {
      // narrow: stack vertically above the original button area
      dlW = totalW;
      playW = totalW;
      playBtn.style.display = 'inline-flex';
      playBtn.style.left = left + 'px';
      playBtn.style.top = (top - totalH - gap) + 'px';
      playBtn.style.width = playW + 'px';
      playBtn.style.height = totalH + 'px';

      dlBtn.style.display = 'inline-flex';
      dlBtn.style.left = left + 'px';
      dlBtn.style.top = top + 'px';
      dlBtn.style.width = dlW + 'px';
      dlBtn.style.height = totalH + 'px';
    } else {
      playBtn.style.display = 'inline-flex';
      playBtn.style.left = left + 'px';
      playBtn.style.top = top + 'px';
      playBtn.style.width = playW + 'px';
      playBtn.style.height = totalH + 'px';

      dlBtn.style.display = 'inline-flex';
      dlBtn.style.left = (left + playW + gap) + 'px';
      dlBtn.style.top = top + 'px';
      dlBtn.style.width = dlW + 'px';
      dlBtn.style.height = totalH + 'px';
    }

    const exporting = isExporting(btn);
    const disabled = !!btn.disabled;
    playBtn.disabled = disabled || exporting;
    dlBtn.disabled = disabled || exporting;

    if (exporting && playArmed) {
      playBtn.innerHTML = '<span class="phi-play-icon">' + SPINNER + '</span><span>正在准备…</span>';
      dlBtn.innerHTML = '<span class="phi-play-icon" style="color:#e2e8f0">' + DL_ICON + '</span><span>下载谱面</span>';
    } else if (exporting && !playArmed) {
      playBtn.innerHTML = '<span class="phi-play-icon">' + PLAY_ICON + '</span><span>' + PLAY_LABEL + '</span>';
      dlBtn.innerHTML = '<span class="phi-play-icon" style="color:#e2e8f0">' + SPINNER + '</span><span>导出中…</span>';
    } else {
      playBtn.innerHTML = '<span class="phi-play-icon">' + PLAY_ICON + '</span><span>' + PLAY_LABEL + '</span>';
      dlBtn.innerHTML = '<span class="phi-play-icon" style="color:#e2e8f0">' + DL_ICON + '</span><span>下载谱面</span>';
    }

    // disabled styling
    for (const b of [playBtn, dlBtn]) {
      b.style.opacity = b.disabled ? '0.55' : '';
      b.style.cursor = b.disabled ? 'not-allowed' : 'pointer';
    }
  }

  playBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const exportBtn = currentExportBtn || findExportButton();
    if (!exportBtn || exportBtn.disabled || isExporting(exportBtn)) return;
    armPlay();
    syncAll();
    exportBtn.click();
  });

  dlBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const exportBtn = currentExportBtn || findExportButton();
    if (!exportBtn || exportBtn.disabled || isExporting(exportBtn)) return;
    disarmPlay(); // ensure normal download
    exportBtn.click();
  });

  // Keep in sync
  function start() {
    syncAll();
    const mo = new MutationObserver(() => { syncAll(); });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    window.addEventListener('resize', syncAll);
    window.addEventListener('scroll', syncAll, true);
    setInterval(syncAll, 500); // cheap safety net
    console.log('[phi-integrate] downloader integration active');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

  window.__phiDownloaderIntegrate = { armPlay, disarmPlay, version: 2 };
})();
