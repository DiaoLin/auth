import { sourceKey, titleKey } from './chart-identity.js';

const DB_NAME = 'phi-import-bridge';
const FILES = 'blobs';
const LIBRARY = 'library';
const TRANSFERS = 'transfers';

export function chartFiles(record) {
  const raw = record?.buffer ?? record?.data ?? record;
  if (Array.isArray(record?.files)) return record.files;
  if (raw instanceof Blob || raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) {
    return [{ path: record.name || 'chart.pez', blob: raw instanceof Blob ? raw : new Blob([raw]) }];
  }
  return [];
}

function describe(record, key) {
  const size = chartFiles(record).reduce((total, file) => total + (file?.blob?.size || 0), 0);
  return { key, name: String(record?.name || key), size };
}

function addMetadata(metadata, { sources = [], ...fingerprints }) {
  const allSources = new Map();
  for (const source of [...(metadata.sources || []), ...sources]) {
    const key = JSON.stringify([sourceKey(source), source.version, source.path]);
    allSources.set(key, source);
  }
  Object.assign(metadata, fingerprints, { sources: [...allSources.values()] });
  metadata.sourceKeys = [...new Set(metadata.sources.map(sourceKey))];
  metadata.titles = [...new Set([...(metadata.charts || []), ...metadata.sources].map(titleKey).filter(Boolean))];
  metadata.chartShapes = [...new Set((metadata.charts || []).map(chart => chart.shape).filter(Boolean))];
  return metadata;
}

function openLibrary() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 4);
    let blocked = false;
    request.onupgradeneeded = ({ oldVersion }) => {
      const db = request.result;
      const files = db.objectStoreNames.contains(FILES)
        ? request.transaction.objectStore(FILES) : db.createObjectStore(FILES);
      let library = request.transaction.objectStoreNames.contains(LIBRARY) && request.transaction.objectStore(LIBRARY);
      if (!library) {
        library = db.createObjectStore(LIBRARY, { keyPath: 'key' });
        files.openCursor().onsuccess = (event) => {
          const cursor = event.target.result;
          if (!cursor) return;
          library.put(describe(cursor.value, cursor.primaryKey));
          cursor.continue();
        };
      }
      if (oldVersion < 3) {
        for (const index of ['sourceKeys', 'titles', 'chartShapes']) library.createIndex(index, index, { multiEntry: true });
        for (const index of ['digest', 'content']) library.createIndex(index, index);
        db.createObjectStore(TRANSFERS).createIndex('expires', 'expires');
      } else {
        // Rebuild title keys for difficulty strings where the code is not the prefix.
        library.openCursor().onsuccess = event => {
          const cursor = event.target.result;
          if (!cursor) return;
          cursor.update(addMetadata(cursor.value, {}));
          cursor.continue();
        };
      }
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

export function readChartMetadata(key) {
  return transact(LIBRARY, 'readonly', tx => tx.objectStore(LIBRARY).get(key));
}

export function findCharts(index, value) {
  return transact(LIBRARY, 'readonly', tx => tx.objectStore(LIBRARY).index(index).getAll(value));
}

export function readChart(key) {
  return transact(FILES, 'readonly', tx => tx.objectStore(FILES).get(key));
}

function complete(record, metadata) {
  const files = chartFiles(record);
  return files.every(file => typeof file?.path === 'string' && file.blob instanceof Blob) &&
    metadata.size > 0 && describe(record, metadata.key).size === metadata.size;
}

export async function readCompleteChart(metadata) {
  const record = await readChart(metadata.key);
  return complete(record, metadata) ? record : null;
}

export function saveChart(key, record, metadata = {}) {
  return transact([FILES, LIBRARY], 'readwrite', tx => {
    tx.objectStore(FILES).put(record, key);
    tx.objectStore(LIBRARY).put(addMetadata(describe(record, key), metadata));
  });
}

export function updateChartMetadata(key, metadata, { unindexedOnly = false } = {}) {
  return transact(LIBRARY, 'readwrite', tx => {
    const store = tx.objectStore(LIBRARY);
    const request = store.get(key);
    request.onsuccess = () => {
      if (request.result && (!unindexedOnly || !request.result.indexed)) store.put(addMetadata(request.result, metadata));
    };
  });
}

// Recheck duplicates in the write transaction: another tab may have saved one during decoding.
export async function saveNewChart(key, record, fingerprints) {
  let duplicate;
  await transact([FILES, LIBRARY], 'readwrite', tx => {
    const blobs = tx.objectStore(FILES);
    const library = tx.objectStore(LIBRARY);
    const indexes = ['digest', 'content'].filter(index => fingerprints[index]);
    function check(index) {
      if (index === indexes.length) {
        blobs.add(record, key);
        library.add(addMetadata(describe(record, key), fingerprints));
        return;
      }
      const field = indexes[index];
      const request = library.index(field).openCursor(fingerprints[field]);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return check(index + 1);
        const metadata = cursor.value;
        const read = blobs.get(metadata.key);
        read.onsuccess = () => {
          if (complete(read.result, metadata)) duplicate = { metadata, record: read.result };
          else cursor.continue();
        };
      };
    }
    check(0);
  });
  return duplicate;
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

export async function sha256(bytes) {
  if (!globalThis.crypto?.subtle) return;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function packageDigest(record) {
  const files = chartFiles(record);
  if (files.length === 1) return sha256(await files[0].blob.arrayBuffer());
}

export async function fetchImportBlob(url) {
  const response = await fetch(url, { cache: 'reload', signal: AbortSignal.timeout?.(90000) });
  if (!response.ok) throw new Error(`下载 ${url} 失败（HTTP ${response.status}）。`);
  const blob = await response.blob();
  if (!blob.size) throw new Error(`下载的资源为空：${url}`);
  return blob;
}

function notifySimulator(data, onProgress) {
  const requestId = newChartKey();
  return new Promise((resolve, reject) => {
    let timer;
    function resetTimer() {
      clearTimeout(timer);
      timer = setTimeout(() => finish(new Error('模拟器未确认导入，请检查资源管理。')), 150000);
    }
    function finish(error, result) {
      clearTimeout(timer);
      window.removeEventListener('message', receive);
      if (error) reject(error);
      else resolve(result);
    }
    function receive(event) {
      if (event.source !== window.parent || event.origin !== location.origin) return;
      const reply = event.data;
      if (reply?.requestId !== requestId) return;
      if (reply.type === 'simphi-import-decision') {
        if (reply.waiting) clearTimeout(timer);
        else resetTimer();
      }
      if (reply.type === 'simphi-import-progress' && typeof reply.text === 'string') onProgress?.(reply.text);
      if (reply.type === 'simphi-import-result') finish(reply.ok ? null : new Error(reply.error || '无法导入谱面。'), reply);
    }
    window.addEventListener('message', receive);
    try {
      resetTimer();
      window.parent.postMessage({ type: 'simphi-import', requestId, ...data }, location.origin);
    } catch (error) {
      finish(error);
    }
  });
}

export async function takeChartTransfer(key) {
  const item = await transact(TRANSFERS, 'readwrite', tx => {
    const store = tx.objectStore(TRANSFERS);
    const request = store.get(key);
    store.delete(key);
    return request;
  });
  if (item?.expires > Date.now()) return item;
}

function simulatorURL(params) {
  const url = new URL('./index.html', import.meta.url);
  url.search = new URLSearchParams(params);
  location.assign(url);
}

export async function useChartInSimulator(key, path, embedded, onProgress) {
  if (embedded) return notifySimulator({ key, path }, onProgress);
  simulatorURL({ importblob: key, ...(path ? { importchart: path } : {}) });
}

export async function sendChartToSimulator(blob, name, embedded, sources = [], onProgress) {
  if (!blob.size) throw new Error('谱面包为空。');
  if (embedded) return notifySimulator({ blob, name, sources }, onProgress);
  const key = newChartKey();
  await transact(TRANSFERS, 'readwrite', tx => {
    const transfers = tx.objectStore(TRANSFERS);
    const now = Date.now();
    transfers.index('expires').openCursor(IDBKeyRange.upperBound(now)).onsuccess = event => {
      const cursor = event.target.result;
      if (!cursor) return;
      cursor.delete();
      cursor.continue();
    };
    transfers.add({ name, blob, sources, expires: now + 600000 }, key);
  });
  simulatorURL({ importblob: key });
}
