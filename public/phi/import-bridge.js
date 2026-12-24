(() => {
  const DB_NAME = 'phi-import-bridge';
  const STORE = 'blobs';
  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function getBlob(key) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }
  async function deleteBlob(key) {
    try {
      const db = await openDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (_) {}
  }
  function getParam(name) {
    const p = new URLSearchParams(location.search);
    return p.get(name) || (location.hash.startsWith('#') ? new URLSearchParams(location.hash.slice(1)).get(name) : null);
  }
  function show(pct, msg) {
    const bar = document.getElementById('import-progress');
    const fill = document.getElementById('import-progress-fill');
    const text = document.getElementById('import-progress-text');
    if (bar) bar.style.display = '';
    if (fill) fill.style.width = Math.max(0, Math.min(100, pct)) + '%';
    if (text) text.textContent = msg;
  }
  async function waitForSimphi(timeoutMs) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (window.__simphi && window.__simphi.uploader) return window.__simphi;
      await new Promise(r => setTimeout(r, 100));
    }
    return window.__simphi || null;
  }
  async function importBlobRecord(record, key) {
    if (!record) { show(0, 'Import failed: chart data not found.'); return; }
    const name = record.name || 'chart.pez';
    const buf = record.buffer || record.data || record;
    const simphi = await waitForSimphi(15000);
    if (!simphi || !simphi.uploader) { show(0, 'Import failed: simulator not ready.'); return; }
    show(100, 'Importing...');
    try {
      const ab = buf instanceof ArrayBuffer ? buf : (buf.buffer ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) : buf);
      simphi.uploader.fireLoad({ name }, ab);
      show(100, 'Import complete. Ready to play.');
      window.__simphiImportDone = true;
      window.dispatchEvent(new CustomEvent('simphi-import-done', { detail: { name } }));
      if (key) deleteBlob(key);
    } catch (e) {
      console.error(e);
      show(0, 'Import failed: ' + (e && e.message || e));
    }
  }

  async function handleImportBlob() {
    const key = getParam('importblob') || getParam('importBlob');
    if (!key) return;
    show(10, 'Loading chart...');
    try {
      const record = await getBlob(key);
      await importBlobRecord(record, key);
    } catch (e) {
      console.error(e);
      show(0, 'Import failed: ' + (e && e.message || e));
    }
  }

  // postMessage support: opener/parent can send { type:'simphi-import', name, buffer }
  window.addEventListener('message', async (ev) => {
    const d = ev && ev.data;
    if (!d || d.type !== 'simphi-import') return;
    show(50, 'Receiving chart...');
    await importBlobRecord({ name: d.name || 'chart.pez', buffer: d.buffer }, null);
  });

  // Signal readiness to opener
  try {
    if (window.opener) window.opener.postMessage({ type: 'simphi-ready' }, '*');
    if (window.parent && window.parent !== window) window.parent.postMessage({ type: 'simphi-ready' }, '*');
  } catch (_) {}

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', handleImportBlob);
  else handleImportBlob();
})();
