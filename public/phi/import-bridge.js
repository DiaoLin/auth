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
  function snapshotCharts(simphi) {
    try { return new Set((simphi && simphi.charts && simphi.charts.keys) ? Array.from(simphi.charts.keys()) : []); }
    catch (_) { return new Set(); }
  }

  async function waitForImportedChart(simphi, beforeKeys, timeoutMs) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const keys = (simphi && simphi.charts && simphi.charts.keys) ? Array.from(simphi.charts.keys()) : [];
        for (let i = keys.length - 1; i >= 0; i--) {
          if (!beforeKeys.has(keys[i])) return keys[i];
        }
        // Fallback: if nothing "new" but a chart exists and selectchart changed, return current.
      } catch (_) {}
      await new Promise(r => setTimeout(r, 120));
    }
    return null;
  }

  async function waitForReadingSettled(timeoutMs, chartFound) {
    // Best-effort: wait until status text no longer mentions "reading files".
    const start = Date.now();
    let sawReading = false;
    while (Date.now() - start < timeoutMs) {
      const nodes = [];
      const msg = document.getElementById('msg-out');
      if (msg) nodes.push(msg);
      // common status containers
      document.querySelectorAll('#mask, .mask, .status, [id*="status"], [class*="status"]').forEach(n => nodes.push(n));
      const text = nodes.map(n => (n.textContent || '')).join('\n').toLowerCase();
      const reading = text.includes('reading files') || text.includes('reading file') || text.includes('读取文件');
      if (reading) sawReading = true;
      if (sawReading && !reading) return true;
      // If we never observed the reading text but chart is already present, don't block long.
      if (!sawReading && chartFound && (Date.now() - start) > 1500) return true;
      await new Promise(r => setTimeout(r, 120));
    }
    return false;
  }

  function selectChartByName(simphi, chartName) {
    if (!simphi || !chartName) return false;
    try {
      const sel = simphi.selectchart;
      if (!sel) return false;
      const opts = Array.from(sel.options || []);
      const match = opts.find(o => o.value === chartName || o.textContent === chartName);
      if (!match) return false;
      sel.value = match.value;
      sel.dispatchEvent(new Event('change'));
      return true;
    } catch (_) {
      return false;
    }
  }

  async function importBlobRecord(record, key) {
    if (!record) { show(0, 'Import failed: chart data not found.'); return; }
    const name = record.name || 'chart.pez';
    const buf = record.buffer || record.data || record;
    const simphi = await waitForSimphi(15000);
    if (!simphi || !simphi.uploader) { show(0, 'Import failed: simulator not ready.'); return; }
    show(100, 'Importing...');
    window.__simphiImportParsing = true;
    window.dispatchEvent(new CustomEvent('simphi-import-parsing', { detail: { name } }));
    try {
      const beforeKeys = snapshotCharts(simphi);
      const ab = buf instanceof ArrayBuffer ? buf : (buf.buffer ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) : buf);
      await Promise.resolve(simphi.uploader.fireLoad({ name }, ab));

      // Wait for parsing/reading to settle and chart to appear.
      show(100, 'Reading files...');
      const newChart = await waitForImportedChart(simphi, beforeKeys, 30000);
      await waitForReadingSettled(15000, !!newChart);
      // Give select/options a moment to update.
      await new Promise(r => setTimeout(r, 150));
      const chartToSelect = newChart || (simphi.selectchart && simphi.selectchart.value) || null;
      if (chartToSelect) selectChartByName(simphi, chartToSelect);

      window.__simphiImportParsing = false;
      window.__simphiImportDone = true;
      window.dispatchEvent(new CustomEvent('simphi-import-done', { detail: { name, chart: chartToSelect } }));
      show(100, 'Import complete. Ready to play.');
      if (key) deleteBlob(key);
    } catch (e) {
      console.error(e);
      window.__simphiImportParsing = false;
      window.dispatchEvent(new CustomEvent('simphi-import-error', { detail: e }));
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
