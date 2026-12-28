import { strongSourceKey } from './chart-identity.js';

const plays = 'plays';
const summaries = 'chartSummaries';
const sync = 'sync';
const pendingPrefix = 'simphi-pending-play:';
let database;
const changes = new EventTarget();
const channel = globalThis.BroadcastChannel && new BroadcastChannel('phi-play-history');
channel?.addEventListener('message', () => changes.dispatchEvent(new Event('change')));

export function onHistoryChange(handler) {
  changes.addEventListener('change', handler);
}

function historyChanged() {
  changes.dispatchEvent(new Event('change'));
  channel?.postMessage('change');
}

function openHistory() {
  if (database) return database;
  database = new Promise((resolve, reject) => {
    const request = indexedDB.open('phi-play-history', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      const records = db.createObjectStore(plays, { keyPath: 'id' });
      records.createIndex('endedAt', ['endedAt', 'id']);
      records.createIndex('chartEndedAt', ['chartKey', 'endedAt', 'id']);
      records.createIndex('fingerprintEndedAt', ['chart.fingerprint', 'endedAt', 'id']);
      db.createObjectStore(summaries, { keyPath: 'key' });
      db.createObjectStore(sync, { keyPath: 'id' }).createIndex('status', 'status');
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); database = undefined; };
      db.onclose = () => { database = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch(error => {
    database = undefined;
    throw error;
  });
  return database;
}

async function transact(stores, mode, operation) {
  const db = await openHistory();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    tx.onabort = () => reject(tx.error || new Error('无法完成游玩记录存储操作。'));
    try {
      const request = operation(tx);
      tx.oncomplete = () => resolve(request?.result);
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

function chartKey(chart) {
  const sources = chart.sources.map(source => JSON.stringify([source.provider, strongSourceKey(source), source.version]));
  return JSON.stringify([chart.libraryKey, chart.path, chart.fingerprint, chart.signature, chart.packageDigest, sources.sort()]);
}

export function betterPlay(candidate, best) {
  return candidate && (!best || candidate.score > best.score || candidate.score === best.score && candidate.accuracy > best.accuracy);
}

function addToSummary(summary, play) {
  summary.count++;
  if (play.endedAt >= summary.latest) {
    summary.latest = play.endedAt;
    summary.chart = play.chart;
  }
  if (play.countsTowardsBest && betterPlay(play, summary.best)) {
    const { score, accuracy, rating } = play;
    summary.best = { score, accuracy, rating };
  }
  return summary;
}

function emptySummary(key) {
  return { key, count: 0, latest: 0, best: null };
}

// A reload can abort an IndexedDB transaction. Keep each finished play in this tab until it commits.
export function stagePlay(play) {
  try {
    sessionStorage.setItem(pendingPrefix + play.id, JSON.stringify(play));
  } catch { /* IndexedDB can still save the play if session storage is unavailable. */ }
}

export async function restorePendingPlays() {
  let keys;
  try {
    keys = Object.keys(sessionStorage).filter(key => key.startsWith(pendingPrefix));
  } catch { return; }
  const pending = [];
  for (const key of keys) {
    try {
      const play = JSON.parse(sessionStorage.getItem(key));
      if (play?.id === key.slice(pendingPrefix.length) && Array.isArray(play.chart?.sources)) pending.push(play);
    } catch { /* Skip malformed entries so the other plays can still be recovered. */ }
  }
  await Promise.all(pending.map(savePlay));
}

export async function savePlay(play) {
  const key = chartKey(play.chart);
  await transact([plays, summaries, sync], 'readwrite', tx => {
    const records = tx.objectStore(plays);
    const summaryStore = tx.objectStore(summaries);
    const queued = tx.objectStore(sync).get(play.id);
    records.getKey(play.id).onsuccess = event => {
      if (event.target.result !== undefined || queued.result?.status === 'deleted') return;
      records.add({ ...play, chartKey: key });
      tx.objectStore(sync).put({ id: play.id, status: 'pending' });
      summaryStore.get(key).onsuccess = event => {
        summaryStore.put(addToSummary(event.target.result || emptySummary(key), play));
      };
    };
  });
  try { sessionStorage.removeItem(pendingPrefix + play.id); } catch { /* Already committed. */ }
  historyChanged();
}

export function listPlaySummaries() {
  return transact(summaries, 'readonly', tx => tx.objectStore(summaries).getAll());
}

function chartRange(key, before) {
  return IDBKeyRange.bound([key], [key, ...(before || [[]])], false, true);
}

export async function listPlays(keys, before, pageSize = 20) {
  const page = [];
  await transact(plays, 'readonly', tx => {
    const index = tx.objectStore(plays).index('chartEndedAt');
    // Merge the newest row from each matching snapshot using the index order.
    function take(cursors) {
      const first = cursors.reduce((latest, cursor) => !latest || indexedDB.cmp(cursor.key.slice(1), latest.key.slice(1)) > 0 ? cursor : latest, null);
      if (!first || page.length > pageSize) return;
      page.push(first.value);
      if (page.length <= pageSize) first.continue();
    }
    const cursors = new Map();
    let waiting = keys.length;
    for (const key of keys) {
      index.openCursor(chartRange(key, before), 'prev').onsuccess = ({ target }) => {
        if (target.result) cursors.set(key, target.result);
        else cursors.delete(key);
        if (!waiting || --waiting === 0) take([...cursors.values()]);
      };
    }
  });
  const hasMore = page.length > pageSize;
  const records = page.slice(0, pageSize);
  const last = records.at(-1);
  return { records, next: hasMore ? [last.endedAt, last.id] : null };
}

export function exportPlays() {
  return transact(plays, 'readonly', tx => tx.objectStore(plays).index('endedAt').getAll());
}

function tombstone(tx, id) {
  tx.objectStore(sync).put({ id, status: 'deleted', deletedAt: Date.now() });
}

export async function deletePlay(id) {
  await transact([plays, summaries, sync], 'readwrite', tx => {
    const records = tx.objectStore(plays);
    const summaryStore = tx.objectStore(summaries);
    records.get(id).onsuccess = event => {
      if (!event.target.result) return;
      const { chartKey: key } = event.target.result;
      records.delete(id);
      tombstone(tx, id);
      const summary = emptySummary(key);
      records.index('chartEndedAt').openCursor(chartRange(key)).onsuccess = event => {
        const cursor = event.target.result;
        if (cursor) {
          addToSummary(summary, cursor.value);
          cursor.continue();
        } else if (summary.count) summaryStore.put(summary);
        else summaryStore.delete(key);
      };
    };
  });
  historyChanged();
}

// An omitted key list clears all plays, including those whose charts were deleted.
export async function deletePlays(keys) {
  await transact([plays, summaries, sync], 'readwrite', tx => {
    const records = tx.objectStore(plays);
    const summaryStore = tx.objectStore(summaries);
    function remove(event) {
      const cursor = event.target.result;
      if (!cursor) return;
      tombstone(tx, cursor.primaryKey);
      cursor.delete();
      cursor.continue();
    }
    if (!keys) {
      summaryStore.clear();
      records.openCursor().onsuccess = remove;
      return;
    }
    for (const key of keys) {
      summaryStore.delete(key);
      records.index('chartEndedAt').openCursor(chartRange(key)).onsuccess = remove;
    }
  });
  historyChanged();
}
