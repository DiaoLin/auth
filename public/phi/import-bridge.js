import { deleteChart, fetchImportBlob, findCharts, listCharts, newChartKey, packageDigest, readChart, readChartMetadata, readCompleteChart, saveNewChart, takeChartTransfer, updateChartMetadata } from './chart-library.js';
import { chartSnapshot, memoryChartSnapshot, titleKey } from './chart-identity.js';
import { chartKeys, decodeResources, inspectResources, installResources, releaseUninstalled, selectChart, unloadResources } from './chart-resources.js';
import { checkOnlineImport, chooseLocal } from './online-import.js';
import { phiNotice, showPhiDialog } from './dialog.js';
import { forgetPlayChart, registerPlayChart } from './play-capture.js';
import { createPlayHistoryView } from './play-history-view.js';

const list = document.getElementById('local-chart-list');
const storageStatus = document.getElementById('local-storage-status');
const groups = new Map();
let saved = [];
let pending = false;
let refreshVersion = 0;
let lastStatus;
const playHistory = createPlayHistoryView(render);
const initialIndex = listCharts().then(backfill).then(refresh).catch(error => console.warn('无法读取谱面索引：', error));

function displayStatus() {
  const status = lastStatus && document.getElementById(lastStatus.id);
  if (!status) return;
  if (status.textContent !== lastStatus.text) status.textContent = lastStatus.text;
  status.classList.toggle('danger', lastStatus.error);
}

function signal(type, detail) {
  window.dispatchEvent(new CustomEvent(`simphi-${type}`, { detail }));
}

async function getEngine() {
  if (!window.__simphi?.main.chartResources?.ready) {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        window.removeEventListener('simphi-engine-ready', ready);
        reject(new Error('模拟器尚未就绪。'));
      }, 30000);
      function ready() {
        clearTimeout(timer);
        resolve();
      }
      window.addEventListener('simphi-engine-ready', ready, { once: true });
    });
  }
  return window.__simphi;
}

async function run(action, task, { source, statusId, onProgress } = {}) {
  if (pending) return { ok: false, error: '有其他资源操作正在进行，请稍后重试。' };
  pending = window.__simphiImportParsing = true;
  if (lastStatus) {
    const previous = document.getElementById(lastStatus.id);
    if (previous) previous.textContent = '';
    lastStatus = undefined;
  }
  function report(text, error = false) {
    if (!statusId) return;
    lastStatus = { id: statusId, text, error };
    displayStatus();
  }
  function progress(text) {
    report(text);
    onProgress?.(text);
  }
  let detail;
  let result;
  try {
    progress(`正在${action}…`);
    signal('import-parsing');
    render();
    detail = await task(progress);
    result = { ok: true };
  } catch (error) {
    result = { ok: false, error: `${action}失败：${error.message || error}` };
  } finally {
    pending = window.__simphiImportParsing = false;
  }

  const message = result.error ?? (detail?.cancelled ? `${action}已取消。`
    : detail?.reused ? `${action}完成：已使用本地副本。` : `${action}完成。`);
  report(message, !result.ok);
  signal('resources-changed');
  render();
  void refresh();
  if (source) {
    if (result.ok && !detail?.cancelled) signal('import-done', { source, ...detail });
    if (!result.ok) signal('import-error', { source, message });
  }
  return { ...result, ...detail };
}

function registerGroup(simphi, group, metadata) {
  if (!group || !metadata) return;
  group.metadata = metadata;
  for (const key of chartKeys(simphi, group)) {
    const path = key.slice(group.prefix.length);
    const chart = metadata.charts?.find(chart => chart.path === path) || { path };
    registerPlayChart(key, chartSnapshot(metadata, chart));
  }
}

async function loadRecord({ key, record, path, decoded, metadata }) {
  if (!record) throw new Error('找不到该谱面包，可能已在其他页面删除。');
  const simphi = await getEngine();
  const existing = groups.get(key);
  if (existing) {
    const keys = chartKeys(simphi, existing);
    const target = path ? existing.prefix + path : null;
    if (keys.includes(target) || !keys.includes(simphi.selectchart.value)) {
      const selected = keys.includes(target) ? target : keys[0];
      if (selected !== simphi.selectchart.value) {
        await simphi.main.chartResources.stop();
        selectChart(simphi, selected);
      }
    }
    return { name: existing.name };
  }
  metadata ??= await readChartMetadata(key);
  let fingerprints;
  if (!decoded) {
    const fingerprint = !metadata?.indexed;
    const inspection = await inspectResources(record, { fingerprint, sources: metadata?.sources,
      digest: fingerprint ? metadata?.digest || await packageDigest(record) : undefined });
    decoded = await decodeResources(simphi, inspection);
    fingerprints = inspection.metadata;
    if (fingerprints) fingerprints.incomplete ||= decoded.incomplete;
  }
  const { entries } = decoded;
  const name = record.name || String(key);
  const group = entries.some(entry => entry.type === 'chart') ? { key, name, prefix: `@pack/${newChartKey()}/` } : null;
  try {
    await simphi.main.chartResources.stop();
    if (fingerprints && metadata) await updateChartMetadata(key, fingerprints);
  } catch (error) {
    releaseUninstalled(entries);
    throw error;
  }
  installResources(simphi, entries, group, path);
  if (group) {
    registerGroup(simphi, group, { ...metadata, ...fingerprints, key, name });
    groups.set(key, group);
  }
  return { name };
}

function sourceLinks(sources, charts, localCharts = charts) {
  return sources.flatMap(source => {
    if (!source?.provider || source.id == null) return [];
    const title = titleKey(source);
    const chart = source.path ? charts.find(chart => chart.path === source.path)
      : charts.find(chart => title && titleKey(chart) === title) || charts[0];
    if (!chart) return [];
    const local = localCharts.find(item => item.path === chart.path && item.signature === chart.signature)
      || localCharts.find(item => chart.signature && item.signature === chart.signature);
    const { provider, id, version, name, level } = source;
    return local ? [{ provider, id, version, name, level, path: local.path }] : [];
  });
}

async function reusePackage({ metadata, record }, sources, charts = metadata.charts || []) {
  let links = sourceLinks(sources, charts, metadata.charts || charts);
  const result = await loadRecord({ key: metadata.key, record, path: links[0]?.path || metadata.charts?.[0]?.path });
  if (!charts.length && sources.length) {
    const indexed = await readChartMetadata(metadata.key);
    links = sourceLinks(sources, indexed?.charts || []);
    if (links[0]?.path) await loadRecord({ key: metadata.key, record, path: links[0].path });
  }
  if (links.length) {
    await updateChartMetadata(metadata.key, { sources: links });
    registerGroup(window.__simphi, groups.get(metadata.key), await readChartMetadata(metadata.key));
  }
  return { ...result, reused: true };
}

async function findPackage(index, value) {
  if (!value) return;
  for (const metadata of await findCharts(index, value)) {
    const record = await readCompleteChart(metadata);
    if (record) return { metadata, record };
  }
}

async function checkContent(fingerprints, onDecision) {
  const shapes = fingerprints.charts.map(chart => chart.shape).sort();
  if (!shapes.length || !shapes[0]) return { action: 'continue' };
  const matches = new Map();
  for (const shape of new Set(shapes)) {
    for (const metadata of await findCharts('chartShapes', shape)) matches.set(metadata.key, metadata);
  }
  const differentResources = [];
  let partial = false;
  for (const metadata of matches.values()) {
    if (!await readCompleteChart(metadata)) continue;
    const localShapes = metadata.charts.map(chart => chart.shape).sort();
    if (shapes.length === localShapes.length && shapes.every((shape, index) => shape === localShapes[index])) {
      const path = metadata.charts.find(chart => chart.shape === fingerprints.charts[0].shape)?.path;
      differentResources.push({ metadata, path });
    } else {
      partial = true;
    }
  }
  if (differentResources.length || partial) onDecision?.(true);
  if (differentResources.length) return chooseLocal({ title: '资源不同',
    message: `谱面内容相同，但音频、背景、特效或其他资源不同。${partial ? '\n其他本地谱面包也有部分重复。' : ''}`,
    matches: differentResources, continueLabel: '保留为另一版本' });
  if (partial) return chooseLocal({ title: '部分谱面重复',
    message: '仅部分谱面与本地谱面包重复。继续导入会保留整个谱面包。',
    matches: [], continueLabel: '继续导入' });
  return { action: 'continue' };
}

async function loadLocal(key, path) {
  const result = await loadRecord({ key, record: await readChart(key), path });
  return { ...result, reused: true };
}

async function importRecord(record, { progress, sources = [], allowLoose = false, onDecision }) {
  const simphi = await getEngine();
  progress(sources.some(({ version }) => version?.kind === 'package-sha256') ? '正在校验谱面包…' : '正在检查谱面包是否重复…');
  const digest = await packageDigest(record);
  for (const { version } of sources) {
    if (version?.kind === 'package-sha256' && digest !== version.value) throw new Error('谱面包的 SHA-256 与线上校验值不一致。');
  }
  const exact = await findPackage('digest', digest);
  if (exact) {
    progress('正在加载本地副本…');
    return reusePackage(exact, sources);
  }
  progress('正在解析谱面…');
  const inspection = await inspectResources(record, { fingerprint: true, digest, sources });
  const { metadata } = inspection;
  // Only the first import during migration may need to wait for the one-time old-library scan.
  await initialIndex;
  const migrated = await findPackage('digest', digest);
  if (migrated) {
    progress('正在加载本地副本…');
    return reusePackage(migrated, sources);
  }
  const equivalent = await findPackage('content', metadata.content);
  if (equivalent) {
    progress('正在加载本地副本…');
    return reusePackage(equivalent, sources, metadata.charts);
  }
  if (!allowLoose) {
    let decision;
    try {
      decision = await checkContent(metadata, onDecision);
    } finally {
      onDecision?.(false);
    }
    if (decision.action === 'cancel') return { cancelled: true };
    if (decision.action === 'local') {
      progress('正在加载本地副本…');
      return loadLocal(decision.key, decision.path);
    }
  }

  progress('正在加载谱面与资源…');
  const decoded = await decodeResources(simphi, inspection, allowLoose);
  const key = newChartKey();
  if (!metadata.charts.length) return loadRecord({ key, record, decoded });
  metadata.sources = sourceLinks(sources, metadata.charts);
  const path = metadata.sources[0]?.path || sources[0]?.path;
  metadata.incomplete ||= decoded.incomplete;
  let duplicate;
  try {
    duplicate = await saveNewChart(key, record, metadata);
  } catch (error) {
    releaseUninstalled(decoded.entries);
    throw error;
  }
  if (duplicate) {
    releaseUninstalled(decoded.entries);
    return reusePackage(duplicate, sources, metadata.charts);
  }
  try {
    return await loadRecord({ key, record, path, decoded, metadata });
  } catch (error) {
    await deleteChart(key);
    throw error;
  }
}

async function removeLoaded(key, looseChart) {
  const group = groups.get(key);
  if (!group && !looseChart) return;
  const simphi = await getEngine();
  await simphi.main.chartResources.stop();
  for (const chart of chartKeys(simphi, group)) forgetPlayChart(chart);
  unloadResources(simphi, group, looseChart);
  groups.delete(key);
}

function button(text, handler, disabled = pending) {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = text;
  if (text !== '删除') element.className = 'select-btn';
  element.disabled = disabled;
  element.addEventListener('click', handler);
  return element;
}

function makeRow(name, status, selected, fileName = name) {
  const row = document.createElement('div');
  row.className = 'chart-item' + (selected ? ' active' : '');
  const header = document.createElement('div');
  header.className = 'chart-item-main';
  const title = document.createElement('span');
  title.className = 'chart-item-name';
  title.textContent = name;
  title.title = fileName === name ? name : `${name}\n${fileName}`;
  const meta = document.createElement('span');
  meta.className = 'chart-item-meta';
  meta.textContent = status;
  header.append(title, meta);
  row.append(header);
  return { row, header };
}

const chartLabel = ({ name, level }) => level ? `${name} · ${level}` : name;

function rowActions(key) {
  const status = document.createElement('span');
  status.id = `chart-action-${encodeURIComponent(key)}`;
  status.className = 'chart-item-meta action-status';
  status.setAttribute('role', 'status');
  return {
    status,
    run: (action, task, source) => run(action, task, { source, statusId: status.id }),
  };
}

function render() {
  const simphi = window.__simphi;
  const current = simphi?.selectchart.value;
  const rows = [];
  const sizeText = bytes => bytes ? ` · ${(bytes / 1048576).toFixed(1)} MB` : '';
  const names = new Map(Array.from(simphi?.selectchart.options || [], option => [option.value, option.textContent]));
  const labels = new Map(saved.map(item => [item.key, item]));
  const associated = new Set();
  function addHistory(header, chart, siblings = []) {
    const matches = playHistory.matches(chart, siblings);
    for (const item of matches) associated.add(item.key);
    playHistory.decorate(header, chart, matches, JSON.stringify([chart.libraryKey, chart.path]));
  }
  for (const [key, group] of groups) {
    if (!labels.get(key)?.charts?.length) labels.set(key, group.metadata);
  }
  for (const metadata of labels.values()) {
    const { key, name, size } = metadata;
    const group = groups.get(key);
    const keys = chartKeys(simphi, group);
    const selected = keys.includes(current);
    const charts = new Map((metadata.charts || []).map(chart => [chart.path, chart]));
    for (const key of keys) {
      const path = key.slice(group.prefix.length);
      if (!charts.has(path)) charts.set(path, { path });
    }
    const snapshots = [...charts.values()].map(chart => chartSnapshot(metadata, chart));
    const single = snapshots.length === 1 ? snapshots[0] : null;
    const label = single && single.name !== single.path ? chartLabel(single) : name;
    const status = keys.length ? `已加载 · ${keys.length} 张谱面${selected ? ' · 当前' : ''}` : '未加载';
    const { row, header } = makeRow(label, status + sizeText(size), selected, name);
    const actions = rowActions(JSON.stringify([key]));
    if (keys.length) {
      if (keys.length === 1) header.append(button('选择', () => selectChart(simphi, keys[0])));
      header.append(button('卸载', () => actions.run('卸载', () => removeLoaded(key))));
    } else {
      header.append(button('加载', () => actions.run('加载', async () => loadRecord({ key, record: await readChart(key) }), 'library')));
    }
    header.append(button('删除', async () => {
      const choice = await showPhiDialog({ title: '彻底删除谱面包',
        message: `彻底删除“${name}”？这会卸载谱面并删除浏览器里保存的谱面包。`,
        choices: [['delete', '彻底删除']] });
      if (choice !== 'delete') return;
      void actions.run('删除', async () => {
        await removeLoaded(key);
        await deleteChart(key);
        saved = saved.filter(item => item.key !== key);
      });
    }));
    row.append(actions.status);
    rows.push(row);
    if (single) {
      addHistory(header, single);
      continue;
    }
    for (const snapshot of snapshots) {
      const loaded = group && group.prefix + snapshot.path;
      const { row: child, header: childHeader } = makeRow(chartLabel(snapshot), loaded === current ? '当前谱面' : '', loaded === current);
      child.classList.add('chart-item-child');
      const actions = rowActions(JSON.stringify([key, snapshot.path]));
      if (keys.includes(loaded)) childHeader.append(button('选择', () => selectChart(simphi, loaded)));
      else childHeader.append(button('加载此谱面', () => actions.run('加载', () => loadLocal(key, snapshot.path), 'library')));
      child.append(actions.status);
      addHistory(childHeader, snapshot, snapshots);
      rows.push(child);
    }
  }
  for (const key of simphi?.charts.keys() || []) {
    if (key.startsWith('@pack/')) continue;
    const name = names.get(key) || key;
    const { row, header } = makeRow(name, '仅在内存中', current === key);
    const actions = rowActions(JSON.stringify([null, key]));
    header.append(button('选择', () => selectChart(simphi, key)), button('卸载', () => actions.run('卸载', () => removeLoaded(null, key))));
    row.append(actions.status);
    addHistory(header, memoryChartSnapshot(key, name, '', simphi.chartsMD5.get(key)));
    rows.push(row);
  }
  for (const entries of playHistory.orphanGroups(associated)) {
    const { chart, key } = entries[0];
    const { row, header } = makeRow(chartLabel(chart), '历史记录（谱面已删除）', false);
    playHistory.decorate(header, chart, entries, key, true);
    rows.push(row);
  }
  list.replaceChildren(...(rows.length ? rows : [makeRow('暂无本地谱面', '', false).row]));
  displayStatus();
  playHistory.afterRender();
}

async function refresh() {
  const version = ++refreshVersion;
  try {
    const records = await listCharts();
    if (version !== refreshVersion) return;
    saved = records.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    for (const metadata of saved) {
      if (metadata.charts?.length) registerGroup(window.__simphi, groups.get(metadata.key), metadata);
    }
    storageStatus.textContent = '';
  } catch (error) {
    if (version !== refreshVersion) return;
    storageStatus.textContent = `读取 IndexedDB 失败：${error.message || error}`;
  }
  render();
}

async function backfill(records) {
  const missing = records.filter(record => !record.indexed);
  const schedule = window.requestIdleCallback
    ? callback => window.requestIdleCallback(callback, { timeout: 500 }) : callback => setTimeout(callback, 0);
  for (const item of missing) {
    await new Promise(schedule);
    try {
      const record = await readCompleteChart(item);
      if (!record) continue;
      const digest = item.digest || await packageDigest(record);
      let metadata = { digest };
      try {
        await getEngine();
        ({ metadata } = await inspectResources(record, { fingerprint: true, digest, sources: item.sources, metadataOnly: true }));
      } catch (error) {
        console.warn(`无法为“${item.name}”建立谱面内容索引：`, error);
      }
      // A foreground load may have indexed and decoded this package while the scan was running.
      await updateChartMetadata(item.key, metadata, { unindexedOnly: true });
    } catch (error) {
      console.warn('无法补建本地谱面索引：', error);
    }
  }
}

async function showImportError(result) {
  if (!result.ok) await phiNotice('导入失败', result.error);
  return result;
}

// Plugins let the user decide about already-known charts before requesting any package resources.
export async function importOnlineFiles(getSources, fetchRecord) {
  const result = await run('导入', async progress => {
    progress('正在读取线上谱面信息…');
    const sources = await getSources();
    if (!sources.length) throw new Error('没有找到可用的线上谱面。');
    progress('正在检查本地谱面库…');
    const downloads = [];
    const local = [];
    for (const source of sources) {
      const decision = await checkOnlineImport(source);
      if (decision.action === 'cancel') return { cancelled: true };
      if (decision.action === 'local') local.push(decision);
      else downloads.push(source);
    }
    let imported;
    let selected;
    if (downloads.length) {
      progress('正在下载谱面文件…');
      imported = await importRecord(await fetchRecord(downloads), { sources: downloads, progress });
      if (imported.cancelled) return imported;
      selected = (await getEngine()).selectchart.value;
    }
    for (const decision of local) {
      const loaded = await loadLocal(decision.key, decision.path);
      imported ??= loaded;
      selected ??= (await getEngine()).selectchart.value;
    }
    if (local.length) selectChart(await getEngine(), selected);
    return imported;
  }, { source: 'plugin', statusId: 'import-progress-text' });
  return showImportError(result);
}

export { fetchImportBlob } from './chart-library.js';

export async function downloadRecord(source) {
  const filename = source.pathname.split('/').pop() || 'chart.zip';
  let name = filename;
  try { name = decodeURIComponent(filename); } catch { /* Use the original filename. */ }
  return { name, files: [{ path: name, blob: await fetchImportBlob(source) }] };
}

window.__simphiUploadFiles = (files, statusId = 'upload-feedback') => {
  const first = files[0];
  const name = first.webkitRelativePath.split('/')[0] || (files.length > 1 ? `${first.name} 等 ${files.length} 个文件` : first.name);
  const record = { name, files: files.map(blob => ({ path: blob.webkitRelativePath || blob.name, blob })) };
  return run('导入', progress => importRecord(record, { allowLoose: true, progress }), { source: 'upload', statusId });
};

window.addEventListener('message', async (event) => {
  const data = event.data;
  if (data?.type !== 'simphi-import' || event.origin !== location.origin) return;
  const frame = ['online-frame', 'downloader-frame', 'phira-frame', 'phitogether-frame'].some(id => document.getElementById(id)?.contentWindow === event.source);
  if (!frame && (!window.opener || event.source !== window.opener)) return;
  const name = typeof data.name === 'string' ? data.name : 'chart.pez';
  const reply = (type, detail) => event.source.postMessage({ type, requestId: data.requestId, ...detail }, event.origin);
  const result = await run('导入', progress => {
    const blob = data.blob instanceof Blob ? data.blob : data.buffer instanceof ArrayBuffer ? new Blob([data.buffer]) : null;
    if (!blob && typeof data.key === 'string' && data.key) {
      progress('正在加载本地副本…');
      return loadLocal(data.key, data.path);
    }
    if (!blob?.size) throw new Error('收到的谱面包为空。');
    const record = { name, files: [{ path: name, blob }] };
    const sources = Array.isArray(data.sources) ? data.sources : [];
    return importRecord(record, { sources, progress, onDecision: waiting => reply('simphi-import-decision', { waiting }) });
  }, { source: 'online', onProgress: text => reply('simphi-import-progress', { text }) });
  reply('simphi-import-result', result);
});

const select = document.getElementById('select-chart');
select.addEventListener('change', render);
new MutationObserver(render).observe(select, { childList: true });
document.getElementById('nav-ext').addEventListener('click', refresh);
window.addEventListener('focus', refresh);
render();

const url = new URL(location.href);
const hash = new URLSearchParams(url.hash.slice(1));
const key = url.searchParams.get('importblob') || url.searchParams.get('importBlob') || hash.get('importblob') || hash.get('importBlob');
const path = url.searchParams.get('importchart');
const remote = url.searchParams.get('import') || url.searchParams.get('url');
if (key || remote) {
  for (const param of ['importblob', 'importBlob', 'importchart', 'import', 'url']) url.searchParams.delete(param);
  if (hash.has('importblob') || hash.has('importBlob')) {
    hash.delete('importblob');
    hash.delete('importBlob');
    url.hash = hash.toString();
  }
  history.replaceState(history.state, '', url);
  void run('导入', async progress => {
    if (key) {
      const transferred = await takeChartTransfer(key);
      if (!transferred) {
        progress('正在加载本地副本…');
        return loadLocal(key, path);
      }
      const { blob, name, sources } = transferred;
      return importRecord({ name, files: [{ path: name, blob }] }, { sources, progress });
    }
    const source = new URL(remote, location.href);
    progress('正在检查本地谱面库…');
    await checkOnlineImport();
    progress('正在下载谱面文件…');
    return importRecord(await downloadRecord(source), { progress });
  }, { source: 'link', statusId: 'import-progress-text' }).then(showImportError);
} else {
  void refresh();
}
