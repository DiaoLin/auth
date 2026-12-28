const DB_NAME = 'phi-import-bridge';
const FILES = 'blobs';
const LIBRARY = 'library';

function describe(record, key) {
  const data = record?.buffer || record?.data || record;
  const size = Array.isArray(record?.files)
    ? record.files.reduce((total, file) => total + (file?.blob?.size || 0), 0)
    : data?.byteLength ?? data?.size ?? 0;
  return { key, name: String(record?.name || key), size };
}

function openLibrary() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 2);
    let blocked = false;
    request.onupgradeneeded = () => {
      const db = request.result;
      const files = db.objectStoreNames.contains(FILES)
        ? request.transaction.objectStore(FILES) : db.createObjectStore(FILES);
      const library = db.createObjectStore(LIBRARY, { keyPath: 'key' });
      files.openCursor().onsuccess = (event) => {
        const cursor = event.target.result;
        if (!cursor) return;
        library.put(describe(cursor.value, cursor.primaryKey));
        cursor.continue();
      };
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('请关闭其他旧版模拟器或下载器页面后重试。'));
    };
  });
}

async function transact(stores, mode, operation) {
  const db = await openLibrary();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      tx.onabort = () => reject(tx.error || new Error('浏览器存储事务已取消。'));
      try {
        const request = operation(tx);
        tx.oncomplete = () => resolve(request?.result);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

export function listCharts() {
  return transact(LIBRARY, 'readonly', tx => tx.objectStore(LIBRARY).getAll());
}

export function readChart(key) {
  return transact(FILES, 'readonly', tx => tx.objectStore(FILES).get(key));
}

export function saveChart(key, record) {
  return transact([FILES, LIBRARY], 'readwrite', tx => {
    tx.objectStore(FILES).put(record, key);
    tx.objectStore(LIBRARY).put(describe(record, key));
  });
}

export function deleteChart(key) {
  return transact([FILES, LIBRARY], 'readwrite', tx => {
    tx.objectStore(FILES).delete(key);
    tx.objectStore(LIBRARY).delete(key);
  });
}

export function newChartKey() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export async function sendChartToSimulator(blob, name, embedded) {
  const buffer = await blob.arrayBuffer();
  if (!buffer.byteLength) throw new Error('谱面包为空。');
  const digest = globalThis.crypto?.subtle && await crypto.subtle.digest('SHA-256', buffer);
  const key = digest ? `chart-${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')}` : newChartKey();
  if (!embedded) {
    await saveChart(key, { name, files: [{ path: name, blob }] });
    location.href = '../index.html?importblob=' + encodeURIComponent(key);
    return;
  }

  const requestId = newChartKey();
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('模拟器未确认导入，请检查资源管理。')), 150000);
    function finish(error) {
      clearTimeout(timer);
      window.removeEventListener('message', receive);
      if (error) reject(error);
      else resolve();
    }
    function receive(event) {
      if (event.source !== window.parent || event.origin !== location.origin) return;
      const reply = event.data;
      if (reply?.type !== 'simphi-import-result' || reply.requestId !== requestId) return;
      finish(reply.ok ? null : new Error(reply.error || '无法导入谱面。'));
    }
    window.addEventListener('message', receive);
    try {
      window.parent.postMessage({ type: 'simphi-import', requestId, key, name, buffer }, location.origin, [buffer]);
    } catch (error) {
      finish(error);
    }
  });
}
