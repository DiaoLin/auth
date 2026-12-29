import { checkOnlineImport, packageVersion } from '../online-import.js';
import { fetchImportBlob, sendChartToSimulator, useChartInSimulator } from '../chart-library.js';
import { phiNotice } from '../dialog.js';

const PHIRA_API = 'https://phira.5wyxi.com';
const PHITogether_API = 'https://ptc.realtvop.top';
const PHIZONE_API = 'https://api.phizone.cn';
const params = new URLSearchParams(location.search);
const embedded = params.get('embed') === '1' || params.get('embed') === 'true';
if (embedded) document.documentElement.classList.add('phi-embed');

const list = document.getElementById('list');
const listMeta = document.getElementById('list-meta');
const detail = document.getElementById('detail');
const detailMeta = document.getElementById('detail-meta');
const searchInput = document.getElementById('search-input');
const searchButton = document.getElementById('search-btn');
const refreshButton = document.getElementById('refresh-btn');

const sourceNames = {
  phira: 'Phira',
  phitogether: 'PhiTogether',
  phizone: 'PhiZone',
};

const state = {
  items: [],
  query: '',
  selectedId: null,
  selected: null,
  busy: false,
  sequence: 0,
};
let phiTogetherCatalog;

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function text(value, fallback = '') {
  const result = String(value ?? '').trim();
  return result || fallback;
}

function numberText(value) {
  if (value == null || String(value).trim() === '') return '';
  const number = Number(value);
  return Number.isFinite(number) ? String(number) : text(value);
}

function numericDifficulty(value) {
  if (value == null || String(value).trim() === '') return '';
  const number = Number(value);
  return Number.isFinite(number) ? String(number) : '';
}

function levelLabel(chart) {
  if (chart.displayLevel) return chart.displayLevel;
  const level = text(chart.level);
  const difficulty = numericDifficulty(chart.difficulty);
  if (difficulty) {
    return level && !/\blv\.?\s*\d/i.test(level) ? `${level} Lv.${difficulty}` : level || `Lv.${difficulty}`;
  }
  if (level) {
    return chart.difficulty == null || String(chart.difficulty).trim() === ''
      ? level : `${level} · ${String(chart.difficulty).trim()}`;
  }
  return text(chart.difficulty, '未标定');
}

function sourceBadge(provider) {
  return `<span class="source-badge ${escapeHtml(provider)}">${escapeHtml(sourceNames[provider] || provider)}</span>`;
}

function resultRows(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.data)) return payload.data;
  return Array.isArray(payload?.results) ? payload.results : [];
}

async function fetchJson(url) {
  const response = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout?.(30000) });
  if (!response.ok) throw new Error(`读取目录失败（HTTP ${response.status}）。`);
  return response.json();
}

function chapterName(chapter) {
  const name = chapter?.name;
  if (typeof name === 'string') return name;
  return text(name?.['zh-cn'] || name?.zh || name?.en, text(chapter?.id, '未命名章节'));
}

function chartKey(chart, index) {
  return chart?.id == null ? `${chart?.chart || 'chart'}#${index}` : String(chart.id);
}

function mergePhiTogether(chapterResults) {
  const songs = new Map();
  for (const { chapter, rows } of chapterResults) {
    for (const raw of rows) {
      const id = raw?.id == null ? `${chapter.id}:${raw?.name || songs.size}` : String(raw.id);
      let song = songs.get(id);
      if (!song) {
        song = { ...raw, id, chapters: new Map(), charts: new Map() };
        songs.set(id, song);
      } else {
        for (const [field, value] of Object.entries(raw || {})) {
          if ((song[field] == null || song[field] === '') && value != null) song[field] = value;
        }
      }
      song.chapters.set(chapter.id, chapter.name);
      for (const [index, rawChart] of (raw?.charts || []).entries()) {
        const key = chartKey(rawChart, index);
        const old = song.charts.get(key);
        if (!old) song.charts.set(key, { ...rawChart, id: rawChart?.id ?? key, chapters: new Set([chapter.id]) });
        else {
          old.chapters.add(chapter.id);
          for (const [field, value] of Object.entries(rawChart || {})) {
            if ((old[field] == null || old[field] === '') && value != null) old[field] = value;
          }
        }
      }
    }
  }
  return [...songs.values()].map(song => ({
    id: String(song.id),
    key: `phitogether:${song.id}`,
    provider: 'phitogether',
    name: text(song.name, '(未命名)'),
    composer: text(song.composer),
    illustrator: text(song.illustrator),
    illustration: song.illustration,
    detail: song,
    charts: [...song.charts.values()].map(chart => ({
      ...chart,
      id: String(chart.id),
      sourceId: chart.id,
      displayLevel: levelLabel(chart),
      sourceLevel: levelLabel(chart),
      available: Boolean(chart.chart),
    })),
  }));
}

async function loadPhiTogether() {
  const chapters = resultRows(await fetchJson(`${PHITogether_API}/chapters.json`))
    .filter(chapter => Array.isArray(chapter?.songsListUrls) && chapter.songsListUrls.length)
    .map(chapter => ({ id: String(chapter.id), name: chapterName(chapter), source: chapter }));
  if (!chapters.length) throw new Error('PhiTogether 目录没有可用章节。');
  const chapterResults = await Promise.all(chapters.map(async chapter => ({
    chapter,
    rows: (await Promise.all(chapter.source.songsListUrls.map(url => fetchJson(new URL(url, PHITogether_API))))).flatMap(resultRows),
  })));
  return mergePhiTogether(chapterResults);
}

function normalizePhira(item) {
  return {
    id: String(item.id),
    key: `phira:${item.id}`,
    provider: 'phira',
    name: text(item.name, '(未命名)'),
    composer: text(item.composer),
    illustrator: text(item.illustrator),
    illustration: item.illustration,
    charts: [{
      id: String(item.id),
      sourceId: item.id,
      level: text(item.level),
      difficulty: item.difficulty,
      charter: text(item.charter),
      file: item.file,
      fileSha256: item.fileSha256,
      available: Boolean(item.file),
    }],
    detail: item,
  };
}

async function loadPhira(query) {
  const url = new URL(`${PHIRA_API}/chart`);
  url.searchParams.set('page', '1');
  if (query) url.searchParams.set('search', query);
  const payload = await fetchJson(url);
  return resultRows(payload).map(normalizePhira);
}

function pzLevel(chart) {
  const level = text(chart.level);
  const difficulty = numberText(chart.difficulty);
  return difficulty ? `${level} Lv.${difficulty}` : level || '未标定';
}

function normalizePhiZone(chart) {
  const song = chart.song || {};
  return {
    id: String(chart.id),
    key: `phizone:${chart.id}`,
    provider: 'phizone',
    name: text(song.title, '(未命名)'),
    composer: text(song.authorName),
    illustrator: text(song.illustrator),
    illustration: song.illustration,
    charts: [{
      id: String(chart.id),
      sourceId: chart.id,
      level: text(chart.level),
      difficulty: chart.difficulty,
      displayLevel: pzLevel(chart),
      sourceLevel: `${text(chart.level)} Lv.${0 | Number(chart.difficulty)}`,
      charter: text(chart.authorName).replace(/\[PZUser:\d+:([^\]]+?)(:PZRT)?\]/g, '$1'),
      file: chart.file,
      fileChecksum: chart.fileChecksum,
      format: chart.format,
      song,
      assets: chart.assets,
      available: Boolean(chart.file),
    }],
    detail: chart,
  };
}

async function loadPhiZone(query) {
  const url = new URL(`${PHIZONE_API}/charts/`);
  url.searchParams.set('perpage', '50');
  url.searchParams.set('page', '1');
  if (query) url.searchParams.set('search', query);
  const payload = await fetchJson(url);
  return resultRows(payload).filter(chart => chart?.file).map(normalizePhiZone);
}

function searchLocal(items, query) {
  const needle = query.toLocaleLowerCase();
  if (!needle) return items;
  return items.filter(item => [item.name, item.composer, item.illustrator,
    ...item.charts.flatMap(chart => [chart.charter, chart.level, chart.difficulty])]
    .some(value => String(value ?? '').toLocaleLowerCase().includes(needle)));
}

function sortItems(items) {
  return items.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') ||
    (sourceNames[a.provider] || a.provider).localeCompare(sourceNames[b.provider] || b.provider));
}

function setLoading(message) {
  listMeta.textContent = '加载中...';
  list.innerHTML = `<div class="loading">${escapeHtml(message)}</div>`;
}

function renderList() {
  const items = state.items;
  listMeta.textContent = `${items.length} 条结果`;
  if (!items.length) {
    list.innerHTML = '<div class="empty">没有找到匹配的谱面</div>';
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const item of items) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = `row${item.key === state.selectedId ? ' active' : ''}`;
    row.dataset.id = item.key;
    const charts = item.charts;
    const charters = [...new Set(charts.map(chart => text(chart.charter)).filter(Boolean))];
    const subtitle = [item.composer && `♪ ${item.composer}`, charters.length && `谱师: ${charters.join('、')}`]
      .filter(Boolean).join(' · ');
    const levels = charts.map(levelLabel).join('、');
    row.innerHTML = `<span class="row-main"><span class="row-title"><span class="row-title-text">${escapeHtml(item.name)}</span>${sourceBadge(item.provider)}</span>`
      + `<span class="row-sub">${escapeHtml(subtitle || item.illustrator || '无额外信息')}</span></span>`
      + `<span class="row-meta"><span class="row-level">${escapeHtml(levels || '无可用难度')}</span>${charts.length > 1 ? `${charts.length} 张谱` : ''}</span>`;
    row.addEventListener('click', () => selectItem(item.key));
    fragment.append(row);
  }
  list.replaceChildren(fragment);
}

function metaRow(label, value) {
  if (!value) return '';
  return `<div><span class="k">${escapeHtml(label)}</span><span class="v">${escapeHtml(value)}</span></div>`;
}

function renderDetail() {
  const item = state.selected;
  if (!item) {
    detailMeta.textContent = '未选择';
    detail.className = 'detail-empty';
    detail.textContent = '从左侧选择歌曲，再点击具体难度导入';
    return;
  }
  detailMeta.textContent = `${sourceNames[item.provider] || item.provider} · ID: ${item.id}`;
  detail.className = 'detail';
  const cover = item.illustration
    ? `<img class="cover" id="song-cover" src="${escapeHtml(item.illustration)}" alt="曲绘" loading="lazy" referrerpolicy="no-referrer">`
    : '<div class="cover placeholder">无曲绘</div>';
  const unavailable = item.charts.filter(chart => !chart.available).length;
  const compatibility = unavailable
    ? '部分难度暂时没有公开文件，无法直接导入。'
    : '可直接导入到模拟器；导入前会检查本地谱面库中的同来源版本。';
  detail.innerHTML = cover + sourceBadge(item.provider)
    + `<h2 class="d-title">${escapeHtml(item.name)}</h2>`
    + `<div class="d-meta">${metaRow('来源', sourceNames[item.provider] || item.provider)}${metaRow('曲师', item.composer)}${metaRow('画师', item.illustrator)}${metaRow('谱面ID', item.id)}</div>`
    + `<div class="compatibility${unavailable ? ' warning' : ''}">${escapeHtml(compatibility)}</div>`
    + '<div class="section-label">选择难度后导入</div><div class="difficulty-list">'
    + item.charts.map(chart => {
      const disabled = !chart.available;
      return `<div class="difficulty-row"><div class="difficulty-info"><div class="difficulty-level">${escapeHtml(levelLabel(chart))}</div>`
        + `<div class="difficulty-charter">谱师：${escapeHtml(text(chart.charter, '未知谱师'))}</div></div><div class="difficulty-actions">`
        + `<button class="btn small-btn import-chart" data-chart-id="${escapeHtml(String(chart.id))}" type="button"${disabled ? ' data-unavailable="true" disabled' : ''}>导入 ${escapeHtml(levelLabel(chart))}</button>`
        + `<button class="btn small-btn download-chart" data-chart-id="${escapeHtml(String(chart.id))}" type="button"${disabled ? ' data-unavailable="true" disabled' : ''}>下载</button></div></div>`;
    }).join('') + '</div><div id="action-status" class="status-line" role="status"></div>';
  detail.querySelector('#song-cover')?.addEventListener('error', event => {
    event.currentTarget.replaceWith(Object.assign(document.createElement('div'), { className: 'cover placeholder', textContent: '曲绘加载失败' }));
  }, { once: true });
  for (const button of detail.querySelectorAll('.import-chart')) button.addEventListener('click', async () => {
    const chart = item.charts.find(candidate => String(candidate.id) === button.dataset.chartId);
    if (chart) await importChart(item, chart);
  });
  for (const button of detail.querySelectorAll('.download-chart')) button.addEventListener('click', async () => {
    const chart = item.charts.find(candidate => String(candidate.id) === button.dataset.chartId);
    if (chart) await downloadChart(item, chart);
  });
}

function selectItem(key) {
  state.selectedId = key;
  state.selected = state.items.find(item => item.key === key) || null;
  renderList();
  renderDetail();
}

function safeName(value) {
  return text(value, 'chart').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 100) || 'chart';
}

function stablePart(value) {
  return encodeURIComponent(text(value, 'chart')).replace(/[!'()*]/g, character =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function extension(url, fallback) {
  try {
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    const match = name.match(/\.[a-z\d]{1,8}$/i);
    if (match) return match[0].toLowerCase();
  } catch (_) { /* Use the fallback extension. */ }
  return fallback;
}

function filePath(kind, id, url, fallback, extensionOverride = '') {
  return `${kind}-${stablePart(id)}${extensionOverride || extension(url, fallback)}`;
}

function packageName(item, chart) {
  return `${safeName(item.name)}-${safeName(chart.id)}.pez`;
}

function sourceFor(item, chart, path = '') {
  return {
    provider: item.provider,
    id: chart.sourceId ?? chart.id,
    name: item.name,
    level: chart.sourceLevel || chart.level || levelLabel(chart),
    ...(path ? { path } : {}),
  };
}

async function fetchPhiraChart(item) {
  const fileUrl = String(item.charts[0].file);
  try {
    const proxyUrl = `/api/phira/file?url=${encodeURIComponent(fileUrl)}`;
    const response = await fetch(proxyUrl, { credentials: 'same-origin', cache: 'reload', signal: AbortSignal.timeout?.(90000) });
    if (response.ok) {
      const blob = await response.blob();
      if (blob.size) return blob;
    }
  } catch (_) { /* Fall back to the public API URL. */ }
  return fetchImportBlob(fileUrl);
}

function resourceReferences(chartText) {
  const references = { music: new Set(), image: new Set() };
  try {
    const chart = JSON.parse(chartText);
    function visit(value, key = '') {
      if (typeof value === 'string') {
        if (/^(song|music)$/i.test(key)) references.music.add(value);
        if (/^(background|image|picture)$/i.test(key)) references.image.add(value);
        return;
      }
      if (!value || typeof value !== 'object') return;
      for (const [childKey, child] of Object.entries(value)) visit(child, childKey);
    }
    visit(chart);
  } catch (_) { /* PEC has no JSON resource metadata. */ }
  return references;
}

function replaceQuoted(value, oldValue, newValue) {
  if (!oldValue || oldValue === newValue) return value;
  return value.replaceAll(JSON.stringify(oldValue), JSON.stringify(newValue));
}

async function buildPhiTogether(item, chart, progress) {
  if (!globalThis.JSZip) throw new Error('压缩组件尚未加载，请刷新页面重试。');
  if (!chart.chart || !item.detail?.song) throw new Error('该难度缺少谱面或音乐地址。');
  progress('正在下载谱面文件…');
  const original = await fetchImportBlob(new URL(chart.chart, PHITogether_API));
  const bytes = new Uint8Array(await original.arrayBuffer());
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) throw new Error('该难度是压缩资源，暂不支持直接导入。');
  const chartText = new TextDecoder().decode(bytes);
  let json = false;
  try { JSON.parse(chartText); json = true; } catch (_) { /* PEC uses plain text. */ }
  const musicUrl = item.detail.song;
  const imageUrl = item.illustration;
  const musicPath = filePath('song', item.id, musicUrl, '.mp3');
  const imagePath = imageUrl ? filePath('image', item.id, imageUrl, '.jpg') : '';
  const chartPath = filePath('chart', chart.id, chart.chart, '.json', json ? '.json' : '.pec');
  const [music, image] = await Promise.all([
    fetchImportBlob(new URL(musicUrl, PHITogether_API)),
    imagePath ? fetchImportBlob(new URL(imageUrl, PHITogether_API)) : null,
  ]);
  let chartBlob = original;
  if (json) {
    let rewritten = chartText;
    const references = resourceReferences(chartText);
    references.music.add(new URL(musicUrl, PHITogether_API).pathname.split('/').pop());
    if (imageUrl) references.image.add(new URL(imageUrl, PHITogether_API).pathname.split('/').pop());
    for (const reference of references.music) rewritten = replaceQuoted(rewritten, reference, musicPath);
    for (const reference of references.image) rewritten = replaceQuoted(rewritten, reference, imagePath);
    chartBlob = new Blob([rewritten], { type: 'application/json' });
  }
  const zip = new globalThis.JSZip();
  zip.file(chartPath, chartBlob);
  zip.file(musicPath, music);
  if (image) zip.file(imagePath, image);
  zip.file('info.txt', ['#', `Chart: ${chartPath}`, `Song: ${musicPath}`, `Picture: ${imagePath}`,
    `Name: ${item.name}`, `Level: ${levelLabel(chart)}`, `Composer: ${text(item.composer)}`,
    `Charter: ${text(chart.charter)}`, `Illustrator: ${text(item.illustrator)}`].join('\n'));
  progress('正在整理谱面包…');
  return { blob: await zip.generateAsync({ type: 'blob', compression: 'STORE' }), path: chartPath };
}

async function pzAssets(chart) {
  if (Array.isArray(chart.assets) && chart.assets.length) return chart.assets;
  const payload = await fetchJson(`${PHIZONE_API}/charts/${encodeURIComponent(chart.id)}/assets/?perpage=-1`);
  return resultRows(payload);
}

function basename(url, fallback) {
  try { return decodeURIComponent(new URL(url, PHIZONE_API).pathname.split('/').pop() || fallback); } catch (_) { return fallback; }
}

async function buildPhiZone(item, chart, progress) {
  if (!globalThis.JSZip) throw new Error('压缩组件尚未加载，请刷新页面重试。');
  progress('正在下载 PhiZone 资源…');
  const chartPath = basename(chart.file, `chart-${chart.id}.json`);
  const musicPath = chart.song.file ? basename(chart.song.file, `song-${item.id}.ogg`) : '';
  const imagePath = chart.song.illustration ? basename(chart.song.illustration, `image-${item.id}.webp`) : '';
  const assets = await pzAssets(chart);
  const resources = new Map();
  function add(path, url) {
    if (!path || !url) return;
    if (resources.has(path) && resources.get(path) !== url) throw new Error(`PhiZone 资源文件名冲突：${path}`);
    resources.set(path, url);
  }
  add(chartPath, chart.file);
  add(musicPath, chart.song.file);
  add(imagePath, chart.song.illustration);
  for (const asset of assets) add(asset.name, asset.file);
  const files = await Promise.all([...resources].map(async ([path, url]) => ({ path, blob: await fetchImportBlob(new URL(url, PHIZONE_API)) })));
  const zip = new globalThis.JSZip();
  for (const file of files) zip.file(file.path, file.blob);
  zip.file('info.txt', ['#', `Name: ${item.name}`, `Song: ${musicPath}`, `Picture: ${imagePath}`,
    `Chart: ${chartPath}`, `Level: ${chart.level}`, `Composer: ${item.composer}`,
    `Charter: ${chart.charter}`, `Illustrator: ${item.illustrator}`,
    `Offset: ${chart.id === '2eb9e940-4350-4509-a244-068abd937f44' ? -50 : 0}`].join('\n'));
  progress('正在整理谱面包…');
  return { blob: await zip.generateAsync({ type: 'blob', compression: 'STORE' }), path: chartPath };
}

async function buildPackage(item, chart, progress) {
  if (item.provider === 'phitogether') return buildPhiTogether(item, chart, progress);
  if (item.provider === 'phizone') return buildPhiZone(item, chart, progress);
  return { blob: await fetchPhiraChart(item), path: packageName(item, chart) };
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function setStatus(message, type = '') {
  const element = detail.querySelector('#action-status');
  if (!element) return;
  element.className = `status-line${type ? ` ${type}` : ''}`;
  element.textContent = message || '';
}

function setBusy(busy, message = '') {
  state.busy = busy;
  for (const button of detail.querySelectorAll('button')) {
    button.disabled = busy || button.dataset.unavailable === 'true';
  }
  if (message) setStatus(message);
}

function sourceVersion(item, chart) {
  if (item.provider === 'phira') return packageVersion(chart.fileSha256);
}

async function importChart(item, chart) {
  if (state.busy) return;
  try {
    setBusy(true, '正在检查本地谱面库…');
    const provisional = sourceFor(item, chart);
    provisional.version = sourceVersion(item, chart);
    const decision = await checkOnlineImport(provisional);
    if (decision.action === 'cancel') {
      setStatus('已取消导入。');
      return;
    }
    let result;
    if (decision.action === 'local') {
      setStatus('正在使用本地副本…');
      result = await useChartInSimulator(decision.key, decision.path, embedded, message => setStatus(message));
    } else {
      const built = await buildPackage(item, chart, message => setStatus(message));
      const path = item.provider === 'phira' ? '' : `${packageName(item, chart)}/${built.path}`;
      const source = sourceFor(item, chart, path);
      source.version = sourceVersion(item, chart);
      setStatus('正在导入到模拟器…');
      result = await sendChartToSimulator(built.blob, packageName(item, chart), embedded, [source], message => setStatus(message));
    }
    setStatus(result?.cancelled ? '已取消导入。' : !embedded ? '正在跳转到模拟器…'
      : result?.reused ? `已使用本地副本：${result.name}` : '已导入到模拟器。', 'ok');
  } catch (error) {
    setStatus(`导入失败：${error.message || error}`, 'err');
    void phiNotice('导入失败', error.message || String(error));
  } finally {
    setBusy(false);
  }
}

async function downloadChart(item, chart) {
  if (state.busy) return;
  try {
    setBusy(true, '正在准备谱面包…');
    const built = await buildPackage(item, chart, message => setStatus(message));
    downloadBlob(built.blob, packageName(item, chart));
    setStatus(`下载已开始：${packageName(item, chart)}`, 'ok');
  } catch (error) {
    setStatus(`下载失败：${error.message || error}`, 'err');
    void phiNotice('下载失败', error.message || String(error));
  } finally {
    setBusy(false);
  }
}

async function loadCatalog(force = false) {
  const sequence = ++state.sequence;
  const query = state.query;
  setLoading(query ? '正在搜索各在线来源…' : '正在读取各在线目录…');
  if (force || !phiTogetherCatalog) phiTogetherCatalog = loadPhiTogether();
  const results = await Promise.allSettled([
    loadPhira(query), phiTogetherCatalog.then(items => searchLocal(items, query)), loadPhiZone(query),
  ]);
  if (sequence !== state.sequence) return;
  const items = [];
  let unavailable = 0;
  for (const result of results) {
    if (result.status === 'fulfilled') items.push(...result.value);
    else unavailable++;
  }
  state.items = sortItems(items);
  if (state.selectedId && !state.items.some(item => item.key === state.selectedId)) {
    state.selectedId = null;
    state.selected = null;
  } else if (state.selectedId) {
    state.selected = state.items.find(item => item.key === state.selectedId) || null;
  }
  renderList();
  renderDetail();
  if (unavailable) listMeta.textContent = `${state.items.length} 条结果 · ${unavailable} 个来源暂不可用`;
}

function applySearch() {
  state.query = searchInput.value.trim();
  void loadCatalog();
}

searchButton.addEventListener('click', applySearch);
searchInput.addEventListener('keydown', event => { if (event.key === 'Enter') applySearch(); });
refreshButton.addEventListener('click', () => void loadCatalog(true));
void loadCatalog();
