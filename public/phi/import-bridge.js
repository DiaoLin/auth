import { deleteChart, listCharts, newChartKey, readChart, saveChart } from './chart-library.js';
import { chartKeys, installResources, readResources, releaseUninstalled, selectChart, unloadResources } from './chart-resources.js';

const list = document.getElementById('local-chart-list');
const storageStatus = document.getElementById('local-storage-status');
const groups = new Map();
let saved = [];
let pending = false;
let refreshVersion = 0;

function feedback(text, percent, error = false) {
  const progress = document.getElementById('import-progress');
  progress.style.display = '';
  document.getElementById('import-progress-fill').style.width = `${percent}%`;
  document.getElementById('import-progress-text').textContent = text;
  for (const id of ['resource-feedback', 'upload-feedback']) {
    const status = document.getElementById(id);
    status.textContent = text;
    status.classList.toggle('danger', error);
    status.hidden = false;
  }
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

async function run(action, task, source) {
  if (pending) return { ok: false, error: '有其他资源操作正在进行，请稍后重试。' };
  pending = window.__simphiImportParsing = true;
  let detail;
  let result;
  try {
    feedback(`正在${action}…`, 15);
    signal('import-parsing');
    render();
    detail = await task();
    result = { ok: true };
  } catch (error) {
    result = { ok: false, error: `${action}失败：${error.message || error}` };
  } finally {
    pending = window.__simphiImportParsing = false;
  }

  const message = result.error ?? `${action}完成。`;
  feedback(message, result.ok ? 100 : 0, !result.ok);
  const engine = window.__simphi?.main;
  if (engine?.chartResources.ready) engine.sendText(message);
  signal('resources-changed');
  render();
  void refresh();
  if (source) {
    if (result.ok) signal('import-done', { source, ...detail });
    else signal('import-error', { source, message });
  }
  return result;
}

async function loadRecord({ key, record, persist = false, allowLoose = false }) {
  if (!record) throw new Error('找不到该谱面包，可能已在其他页面删除。');
  const simphi = await getEngine();
  const existing = groups.get(key);
  if (existing) {
    selectChart(simphi, chartKeys(simphi, existing)[0]);
    return { name: existing.name };
  }
  const entries = await readResources(simphi, record, allowLoose);
  const name = record.name || String(key);
  const group = entries.some(entry => entry.type === 'chart') ? { key, name, prefix: `@pack/${newChartKey()}/` } : null;
  try {
    await simphi.main.chartResources.stop();
  } catch (error) {
    releaseUninstalled(entries);
    throw error;
  }
  installResources(simphi, entries, group);
  if (group) {
    try {
      if (persist) await saveChart(key, record);
    } catch (error) {
      unloadResources(simphi, group);
      throw error;
    }
    groups.set(key, group);
  }
  return { name };
}

async function removeLoaded(key, looseChart) {
  const group = groups.get(key);
  if (!group && !looseChart) return;
  const simphi = await getEngine();
  await simphi.main.chartResources.stop();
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

function makeRow(name, status, selected) {
  const row = document.createElement('div');
  row.className = 'chart-item' + (selected ? ' active' : '');
  const title = document.createElement('span');
  title.className = 'chart-item-name';
  title.textContent = title.title = name;
  const meta = document.createElement('span');
  meta.className = 'chart-item-meta';
  meta.textContent = status;
  row.append(title, meta);
  return row;
}

function render() {
  const simphi = window.__simphi;
  const current = simphi?.selectchart.value;
  const rows = [];
  const sizeText = bytes => bytes ? ` · ${(bytes / 1048576).toFixed(1)} MB` : '';
  const names = new Map(Array.from(simphi?.selectchart.options || [], option => [option.value, option.textContent]));
  const labels = new Map(saved.map(item => [item.key, item]));
  for (const [key, group] of groups) {
    if (!labels.has(key)) labels.set(key, group);
  }
  for (const { key, name, size } of labels.values()) {
    const group = groups.get(key);
    const keys = chartKeys(simphi, group);
    const selected = keys.includes(current);
    const status = keys.length ? `已加载 · ${keys.length} 张谱面${selected ? ' · 当前' : ''}` : '未加载';
    const row = makeRow(name, status + sizeText(size), selected);
    if (keys.length) {
      if (keys.length === 1) row.append(button('选择', () => selectChart(simphi, keys[0])));
      row.append(button('卸载', () => run('卸载', () => removeLoaded(key))));
    } else {
      row.append(button('加载', () => run('加载', async () => loadRecord({ key, record: await readChart(key) }), 'library')));
    }
    row.append(button('删除', () => {
      if (!confirm(`彻底删除“${name}”？这会卸载谱面并删除浏览器里保存的谱面包。`)) return;
      void run('删除', async () => {
        await removeLoaded(key);
        await deleteChart(key);
        saved = saved.filter(item => item.key !== key);
      });
    }));
    rows.push(row);
    if (keys.length > 1) {
      for (const chart of keys) {
        const child = makeRow(names.get(chart) || chart.slice(group.prefix.length), chart === current ? '当前谱面' : '', chart === current);
        child.classList.add('chart-item-child');
        child.append(button('选择', () => selectChart(simphi, chart)));
        rows.push(child);
      }
    }
  }
  for (const key of simphi?.charts.keys() || []) {
    if (key.startsWith('@pack/')) continue;
    const name = names.get(key) || key;
    const row = makeRow(name, '仅在内存中', current === key);
    row.append(button('选择', () => selectChart(simphi, key)), button('卸载', () => run('卸载', () => removeLoaded(null, key))));
    rows.push(row);
  }
  list.replaceChildren(...(rows.length ? rows : [makeRow('暂无本地谱面', '', false)]));
}

async function refresh() {
  const version = ++refreshVersion;
  try {
    const records = await listCharts();
    if (version !== refreshVersion) return;
    saved = records.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    storageStatus.textContent = '';
  } catch (error) {
    if (version !== refreshVersion) return;
    storageStatus.textContent = `读取 IndexedDB 失败：${error.message || error}`;
  }
  render();
}

window.__simphiUploadFiles = files => {
  const first = files[0];
  const name = first.webkitRelativePath.split('/')[0] || (files.length > 1 ? `${first.name} 等 ${files.length} 个文件` : first.name);
  const record = { name, files: files.map(blob => ({ path: blob.webkitRelativePath || blob.name, blob })) };
  return run('导入', () => loadRecord({ key: newChartKey(), record, persist: true, allowLoose: true }), 'upload');
};

window.addEventListener('message', async (event) => {
  const data = event.data;
  if (data?.type !== 'simphi-import' || event.origin !== location.origin) return;
  const frame = ['downloader-frame', 'phira-frame'].some(id => document.getElementById(id)?.contentWindow === event.source);
  if (!frame && (!window.opener || event.source !== window.opener)) return;
  const name = typeof data.name === 'string' ? data.name : 'chart.pez';
  const key = typeof data.key === 'string' && data.key ? data.key : newChartKey();
  const result = await run('导入', () => {
    if (!(data.buffer instanceof ArrayBuffer) || !data.buffer.byteLength) throw new Error('收到的谱面包为空。');
    const record = { name, files: [{ path: name, blob: new Blob([data.buffer]) }] };
    return loadRecord({ key, record, persist: true });
  }, 'online');
  event.source.postMessage({ type: 'simphi-import-result', key, requestId: data.requestId, ...result }, event.origin);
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
const remote = url.searchParams.get('import') || url.searchParams.get('url');
if (key || remote) {
  for (const param of ['importblob', 'importBlob', 'import', 'url']) url.searchParams.delete(param);
  if (hash.has('importblob') || hash.has('importBlob')) {
    hash.delete('importblob');
    hash.delete('importBlob');
    url.hash = hash.toString();
  }
  history.replaceState(history.state, '', url);
  void run('导入', async () => {
    if (key) return loadRecord({ key, record: await readChart(key) });
    const source = new URL(remote, location.href);
    const response = await fetch(source);
    if (!response.ok) throw new Error(`下载失败（HTTP ${response.status}）。`);
    const name = decodeURIComponent(source.pathname.split('/').pop() || 'chart.zip');
    const record = { name, files: [{ path: name, blob: await response.blob() }] };
    return loadRecord({ key: newChartKey(), record, persist: true });
  }, 'link');
} else {
  void refresh();
}
