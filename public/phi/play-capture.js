import { fingerprintChartShape } from './chart-fingerprint.js';
import { chartVersion, memoryChartSnapshot } from './chart-identity.js';
import { savePlay, stagePlay } from './play-history.js';

const charts = new Map();
const ratings = ['Φ', 'V', 'S', 'A', 'B', 'C', 'F'];
let active;
let pendingResult;
let requestedPersistence = false;

export function registerPlayChart(key, chart) {
  charts.set(key, chart);
}

export function forgetPlayChart(key) {
  charts.delete(key);
}

function playId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function beginPlay(key, data, name, level, fileId, modifiers) {
  discardPlay();
  const chart = charts.get(key);
  const snapshot = chart || memoryChartSnapshot(key, name, level, fileId);
  active = {
    id: playId(),
    startedAt: Date.now(),
    startedClock: performance.now(),
    pausedMs: 0,
    modifiers,
    chart: snapshot,
    shape: !snapshot.fingerprint && chartVersion(snapshot) !== 'official' &&
      fingerprintChartShape(data, modifiers.offsetMs).catch(() => undefined),
  };
}

export function observePlayModes(autoPlay, dynamicScore, gauge, reversed) {
  if (!active) return;
  const { modifiers } = active;
  modifiers.autoPlay ||= autoPlay;
  modifiers.dynamicScore ||= dynamicScore;
  modifiers.gauge ||= gauge;
  modifiers.reversed ||= reversed;
}

export function pausePlay() {
  if (active) active.pausedAt = performance.now();
}

export function resumePlay() {
  if (active?.pausedAt != null) {
    active.pausedMs += performance.now() - active.pausedAt;
    delete active.pausedAt;
  }
}

export function failPlay() {
  if (active) active.failed = true;
}

export function discardPlay() {
  active = undefined;
  pendingResult = undefined;
}

function reportStorageError(error) {
  console.warn('无法保存游玩记录：', error);
  window.dispatchEvent(new CustomEvent('simphi-history-error', { detail: error.message || String(error) }));
}

export function finishPlay(stat, noteCount) {
  const play = active;
  if (!play) return;
  active = undefined;
  const { id, startedAt, startedClock, pausedAt, pausedMs, modifiers, chart, shape, failed } = play;
  if (modifiers.autoPlay) return;
  const { maxcombo: maxCombo, perfect, good, noteRank, cumDisp, numDisp } = stat;
  const bad = noteRank[6];
  const miss = noteRank[2];
  const record = {
    schemaVersion: 1,
    id,
    startedAt,
    endedAt: Date.now(),
    durationMs: Math.round((pausedAt ?? performance.now()) - startedClock - pausedMs),
    modifiers,
    score: Math.round(stat.scoreNum),
    accuracy: stat.accNum,
    rating: ratings[stat.rankStatus],
    maxCombo,
    noteCount,
    scoreNoteCount: Number.isFinite(stat.numOfNotes) ? stat.numOfNotes : null,
    completed: !failed,
    fullCombo: !failed && noteCount > 0 && !bad && !miss && perfect + good === noteCount,
    countsTowardsBest: !failed && !modifiers.dynamicScore && !modifiers.gauge && !modifiers.reversed,
    judgments: { noteRank: [...noteRank], perfect, good, bad, miss, cumDisp, numDisp, averageOffsetMs: numDisp ? cumDisp / numDisp * 1000 : null },
    chart: { ...chart, version: chartVersion(chart) },
  };
  // The engine can still stop or restart during the transition to the result screen.
  pendingResult = { record, shape };
}

window.addEventListener('simphi-result', () => {
  if (!pendingResult) return;
  const { record, shape } = pendingResult;
  pendingResult = undefined;
  stagePlay(record);
  const write = shape ? shape.then(fingerprint => {
    if (fingerprint) {
      record.chart.fingerprint = fingerprint;
      record.chart.uniqueFingerprint = !record.chart.multiple;
      stagePlay(record);
    }
    return savePlay(record);
  }) : savePlay(record);
  void write.catch(reportStorageError);
  if (!requestedPersistence) {
    requestedPersistence = true;
    void navigator.storage?.persist?.().catch(() => {});
  }
});
