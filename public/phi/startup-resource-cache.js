const STORE = 'assets';
// Bump this when pack.json or a bundled resource changes at the same URL.
const CACHE_VERSION = 1;
const manifest = new URL('./pack.json', import.meta.url);
const resources = new URL('./res/', import.meta.url);
let database;

function openCache() {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('phi-startup-resources', CACHE_VERSION);
    let blocked = false;
    request.onupgradeneeded = () => {
      const db = request.result;
      if (db.objectStoreNames.contains(STORE)) request.transaction.objectStore(STORE).clear();
      else db.createObjectStore(STORE);
    };
    request.onblocked = () => {
      blocked = true;
      resolve(null);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      if (blocked) db.close();
      else resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch(() => null);
}

async function useCache(mode, operation) {
  const db = await openCache();
  if (!db) return;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    tx.onabort = () => reject(tx.error);
    const request = operation(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(request.result);
  }).catch(() => undefined);
}

export async function loadStartupResource(path, decode) {
  const url = new URL(path, manifest);
  const key = url.href;
  const cacheable = key === manifest.href || key.startsWith(resources.href);
  if (cacheable) {
    const cached = await useCache('readonly', store => store.get(key));
    if (cached instanceof Blob) {
      try {
        return await decode(cached);
      } catch { /* Retry a cached resource that no longer decodes. */ }
    }
  }

  const response = await fetch(url, { referrerPolicy: 'no-referrer' });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
  const blob = await response.blob();
  const result = await decode(blob);
  if (cacheable) await useCache('readwrite', store => store.put(blob, key));
  return result;
}

export async function decodeTextureImage(blob) {
  // WebGL's UNPACK_FLIP_Y_WEBGL applies to HTMLImageElement sources.
  const src = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = src;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(src);
  }
}
