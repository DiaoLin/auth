import { chartFiles } from './chart-library.js';
import { fallbackAsset } from './chart-fingerprint.js';
import { restoreChart } from './chart-reader-core.js';

function readInWorker(message, transfer = []) {
  const inspection = message.inspectCharts;
  const action = inspection ? '读取谱面' : '解压';
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(new URL('./assets/zip.worker-DUtxEvpc.js?v=3', import.meta.url));
    } catch (error) {
      if (inspection) resolve({ unavailable: true });
      else reject(error);
      return;
    }
    const timer = setTimeout(() => finish(new Error(`${action}超时`)), inspection ? 150000 : 90000);
    function finish(error, result) {
      clearTimeout(timer);
      worker.terminate();
      if (error) reject(error);
      else resolve(result);
    }
    worker.onmessage = ({ data }) => {
      finish(data.error ? new Error(data.error) : null, data);
    };
    worker.onerror = () => inspection ? finish(null, { unavailable: true }) : finish(new Error(`无法启动${action}程序`));
    worker.onmessageerror = () => finish(new Error(`无法接收${action}结果`));
    try {
      worker.postMessage(message, transfer);
    } catch (error) {
      finish(error);
    }
  });
}

function releaseMedia(media) {
  const video = media?.video;
  if (!video) return;
  video.pause();
  URL.revokeObjectURL(video.src);
  video.removeAttribute('src');
  video.load();
}

export function releaseUninstalled(entries) {
  for (const entry of entries) {
    if (entry.type === 'media') releaseMedia(entry.data);
    if (entry.type === 'image') entry.data.close();
  }
}

export async function inspectResources(record, options = {}) {
  const files = chartFiles(record);
  const result = await readInWorker({ inspectCharts: true, files, options });
  if (result.unavailable) {
    const { inspectChartFiles } = await import('./chart-inspection.js');
    return inspectChartFiles(files, options, async file => {
      const { files } = await readInWorker({ managed: true, ...file }, [file.buffer]);
      return files;
    });
  }
  return result;
}

export async function decodeResources(simphi, inspection, allowLoose) {
  const engine = simphi.main.chartResources;
  const entries = [];
  const invalid = [];
  let incomplete = false;
  try {
    for (const entry of inspection.entries) {
      let decoded = entry;
      if (entry.deferred) decoded = await engine.readFile(entry.file);
      // Extensionless media still gets a decode attempt; a failed chart parse need not be repeated.
      if (entry.type === 'unknown') {
        const media = await engine.readMedia(entry.file);
        if (media.type !== 'unknown' || media.data) decoded = media;
      }
      if (decoded.type === 'unknown') {
        if (decoded.data) invalid.push(entry.pathname);
        if (entry.deferred) incomplete = true;
      } else {
        if (entry.deferred && decoded.type !== entry.type) {
          incomplete = true;
        }
        if (decoded.type === 'chart') restoreChart(decoded);
        entries.push(decoded);
      }
    }
    if (!entries.some(entry => entry.type === 'chart') && (!allowLoose || inspection.hasArchive || !entries.length || invalid.length)) {
      throw new Error(invalid.length ? `无法解析谱面：${invalid.join('、')}` : '没有找到可用的谱面。');
    }
    return { entries, incomplete };
  } catch (error) {
    releaseUninstalled(entries);
    throw error;
  }
}

function remapRows(rows, prefix) {
  return rows.map(row => ({ ...row,
    chart: row.chart == null ? row.chart : prefix + row.chart,
    music: row.music == null ? row.music : prefix + row.music,
    image: row.image == null ? row.image : prefix + row.image }));
}

export function installResources(simphi, entries, group, path) {
  const engine = simphi.main.chartResources;
  const prefix = group?.prefix || '';
  let index = 0;
  try {
    for (; index < entries.length; index++) {
      const entry = entries[index];
      const installed = { ...entry, pathname: prefix + entry.pathname, label: entry.pathname };
      if (prefix && (entry.type === 'info' || entry.type === 'line')) installed.data = remapRows(entry.data, prefix);
      if (prefix && entry.info) installed.info = remapRows(entry.info, prefix);
      if (prefix && entry.line) installed.line = remapRows(entry.line, prefix);
      engine.applyFile(installed);
    }
  } catch (error) {
    releaseUninstalled(entries.slice(index));
    if (group) unloadResources(simphi, group);
    throw error;
  }
  engine.refresh();
  if (group) {
    const keys = chartKeys(simphi, group);
    const first = keys[0];
    // Packages without metadata may still carry their own music or illustration.
    if (first) {
      const sounds = [...simphi.bgms.keys()].filter(key => key.startsWith(group.prefix));
      const images = [...simphi.bgs.keys()].filter(key => key.startsWith(group.prefix));
      for (const chart of keys) {
        engine.chartInfo.unshift({ chart, music: fallbackAsset(chart, sounds), image: fallbackAsset(chart, images) });
      }
      const target = path ? group.prefix + path : null;
      selectChart(simphi, keys.includes(target) ? target : first);
    }
  }
}

export function selectChart(simphi, key) {
  simphi.selectchart.value = key;
  simphi.selectchart.dispatchEvent(new Event('change'));
}

export function chartKeys(simphi, group) {
  return simphi && group ? [...simphi.charts.keys()].filter(key => key.startsWith(group.prefix)) : [];
}

function removeOptions(select, keys) {
  const previous = select.value;
  for (const option of [...select.options]) {
    if (keys.has(option.value)) option.remove();
  }
  if (!keys.has(previous)) select.value = previous;
  select.dispatchEvent(new Event('change'));
}

function removeRows(rows, keys, prefix) {
  for (let index = rows.length - 1; index >= 0; index--) {
    const chart = rows[index].chart;
    if (keys.has(chart) || (prefix && chart?.startsWith(prefix))) rows.splice(index, 1);
  }
}

export function unloadResources(simphi, group, looseChart) {
  const { chartResources: engine, app } = simphi.main;
  const charts = new Set(group ? chartKeys(simphi, group) : [looseChart]);
  const remaining = [...simphi.charts.keys()].filter(key => !charts.has(key));
  const prefix = group?.prefix;
  const chartRows = engine.chartInfo.filter(row => charts.has(row.chart));
  const lineRows = simphi.chartLineDataList.filter(row => charts.has(row.chart));
  const remainingInfo = engine.chartInfo.filter(row => remaining.includes(row.chart));
  const remainingLines = simphi.chartLineDataList.filter(row => remaining.includes(row.chart));
  const audio = new Set([...simphi.bgms.keys()].filter(key => !remainingInfo.some(row => row.music === key) &&
    (prefix ? key.startsWith(prefix) : chartRows.some(row => row.music === key))));
  const images = new Set([...simphi.bgs.keys()].filter(key =>
    !remainingInfo.some(row => row.image === key) && !remainingLines.some(row => row.image === key) &&
    (prefix ? key.startsWith(prefix) : [...chartRows, ...lineRows].some(row => row.image === key))));

  app.bgVideo?.pause();
  app.bgMusic = app.bgVideo = app.chart = null;
  simphi.main.tmps.bgVideo = simphi.main.tmps.bgImage = null;
  simphi.main.tmps.bgMusicHack = () => {};
  for (const key of ['lines', 'lineRenderOrder', 'notes', 'taps', 'drags', 'flicks', 'holds',
    'linesReversed', 'notesReversed', 'tapsReversed', 'dragsReversed', 'flicksReversed',
    'holdsReversed', 'tapholds', 'blockAreas', '_optimizedActive', '_optimizedPrevious',
    '_optimizedPendingBad', '_optimizedDrawDrags', '_optimizedDrawTaps', '_optimizedDrawFlicks',
    '_optimizedFallbackDrags', '_optimizedFallbackTaps', '_optimizedFallbackFlicks']) {
    if (app[key]) app[key].length = 0;
  }

  for (const key of charts) {
    simphi.charts.delete(key);
    simphi.chartsMD5.delete(key);
    simphi.chartsFormat.delete(key);
  }
  removeRows(engine.chartInfo, charts, prefix);
  removeRows(simphi.chartLineDataList, charts, prefix);
  for (const key of audio) {
    releaseMedia(simphi.bgms.get(key));
    simphi.bgms.delete(key);
  }
  for (const key of images) {
    const image = simphi.bgs.get(key);
    image.disposed = true;
    image.base.close();
    image._blur?.close();
    simphi.bgs.delete(key);
  }
  engine.effects.reset();
  engine.effects.activeScratch.length = 0;
  if (prefix) {
    for (const map of [engine.effects.extras, engine.effects.customShaders, engine.effects.programCache]) {
      for (const [key, value] of map) {
        if (!key.startsWith(prefix)) continue;
        if (map === engine.effects.programCache) engine.effects.gl?.deleteProgram(value);
        map.delete(key);
      }
    }
  }

  removeOptions(simphi.selectbgm, audio);
  removeOptions(simphi.selectbg, images);
  removeOptions(simphi.selectchart, charts);
  engine.refresh();
}
