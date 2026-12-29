import { checkOnlineImport } from '../online-import.js';
import { fetchImportBlob, sendChartToSimulator, useChartInSimulator } from '../chart-library.js';
import { phiNotice } from '../dialog.js';

const API_BASE = 'https://ptc.realtvop.top';
const params = new URLSearchParams(location.search);
const embedded = window.parent !== window;
if (params.get('embed') === '1' || params.get('embed') === 'true') document.documentElement.classList.add('phi-embed');

const list = document.getElementById('list');
const listMeta = document.getElementById('list-meta');
const detail = document.getElementById('detail');
const detailMeta = document.getElementById('detail-meta');
const searchInput = document.getElementById('search-input');
const searchButton = document.getElementById('search-btn');
const chapterSelect = document.getElementById('chapter-select');
const refreshButton = document.getElementById('refresh-btn');

const state = {
  chapters: [],
  songs: [],
  chapter: 'all',
  query: '',
  selectedId: null,
  selected: null,
  busy: false,
  catalogSequence: 0,
};

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function text(value, fallback = '') {
  const result = String(value ?? '').trim();
  return result || fallback;
}

function chapterName(chapter) {
  const name = chapter?.name;
  if (typeof name === 'string') return name;
  return text(name?.['zh-cn'] || name?.zh || name?.en, text(chapter?.id, '未命名章节'));
}

function resultRows(payload) {
  if (Array.isArray(payload)) return payload;
  return Array.isArray(payload?.results) ? payload.results : [];
}

async function fetchJson(url) {
  const response = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout?.(30000) });
  if (!response.ok) throw new Error(`读取目录失败（HTTP ${response.status}）。`);
  return response.json();
}

function chartKey(chart, index) {
  return chart?.id == null ? `${chart?.chart || 'chart'}#${index}` : String(chart.id);
}

function mergeCatalog(chapterResults) {
  const songs = new Map();
  for (const { chapter, rows } of chapterResults) {
    for (const raw of rows) {
      const id = raw?.id == null ? `${chapter.id}:${raw?.name || songs.size}` : String(raw.id);
      let song = songs.get(id);
      if (!song) {
        song = { ...raw, id, chapters: new Map(), charts: new Map() };
        songs.set(id, song);
      } else {
        for (const [key, value] of Object.entries(raw || {})) {
          if ((song[key] == null || song[key] === '') && value != null) song[key] = value;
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
    ...song,
    name: text(song.name, '(未命名)'),
    composer: text(song.composer, ''),
    illustrator: text(song.illustrator, ''),
    chapters: song.chapters,
    charts: [...song.charts.values()],
  }));
}

function specialResources(song, chart) {
  const flags = [];
  if (chart?.assets) flags.push('assets ZIP');
  if (chart?.customRes) flags.push('customRes');
  if (song?.unlockVideo) flags.push('解锁视频');
  if (extension(song?.song, '') === '.mp4') flags.push('视频音频');
  return flags;
}

function visibleCharts(song) {
  return state.chapter === 'all' ? song.charts : song.charts.filter(chart => chart.chapters.has(state.chapter));
}

function numberDifficulty(value) {
  if (value == null || String(value).trim() === '') return '';
  const number = Number(value);
  return Number.isFinite(number) ? String(number) : '';
}

function levelLabel(chart) {
  const level = text(chart?.level, '');
  const difficulty = numberDifficulty(chart?.difficulty);
  if (difficulty) return level && !/\blv\.?\s*\d/i.test(level) ? `${level} Lv.${difficulty}` : level || `Lv.${difficulty}`;
  if (level) return chart?.difficulty == null || String(chart.difficulty).trim() === ''
    ? level : `${level} · ${String(chart.difficulty).trim()}`;
  return text(chart?.difficulty, '未标定');
}

function filteredSongs() {
  const query = state.query.toLocaleLowerCase();
  return state.songs.filter(song => {
    if (state.chapter !== 'all' && !song.chapters.has(state.chapter)) return false;
    if (!query) return true;
    const fields = [song.name, song.composer, song.illustrator,
      ...visibleCharts(song).flatMap(chart => [chart.charter, chart.level, chart.difficulty])];
    return fields.some(value => String(value ?? '').toLocaleLowerCase().includes(query));
  });
}

function setCatalogLoading(message) {
  listMeta.textContent = '加载中...';
  list.innerHTML = `<div class="loading">${escapeHtml(message)}</div>`;
}

function renderChapterOptions() {
  const old = state.chapter;
  chapterSelect.replaceChildren(new Option('全部章节', 'all'));
  for (const chapter of state.chapters) chapterSelect.add(new Option(chapter.name, chapter.id));
  state.chapter = [...chapterSelect.options].some(option => option.value === old) ? old : 'all';
  chapterSelect.value = state.chapter;
}

function renderList() {
  const songs = filteredSongs();
  listMeta.textContent = `${songs.length} 首歌曲`;
  if (!songs.length) {
    list.innerHTML = '<div class="empty">没有找到匹配的歌曲</div>';
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const song of songs) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = `row${song.id === state.selectedId ? ' active' : ''}`;
    row.dataset.id = song.id;
    const charts = visibleCharts(song);
    const charters = [...new Set(charts.map(chart => text(chart.charter)).filter(Boolean))];
    const subtitle = [song.composer && `♪ ${song.composer}`, charters.length && `谱师: ${charters.join('、')}`]
      .filter(Boolean).join(' · ');
    const flags = [...new Set(charts.flatMap(chart => specialResources(song, chart)))];
    row.innerHTML = `<span class="row-main"><span class="row-title">${escapeHtml(song.name)}</span>`
      + `<span class="row-sub">${escapeHtml(subtitle || song.illustrator || '无额外信息')}</span></span>`
      + `<span class="row-meta">${charts.length} 张谱${flags.length ? '<br>特殊资源' : ''}</span>`;
    row.addEventListener('click', () => selectSong(song.id));
    fragment.append(row);
  }
  list.replaceChildren(fragment);
}

function metaRow(label, value) {
  if (!value) return '';
  return `<div><span class="k">${escapeHtml(label)}</span><span class="v">${escapeHtml(value)}</span></div>`;
}

function renderDetail() {
  const song = state.selected;
  if (!song) {
    detailMeta.textContent = '未选择';
    detail.className = 'detail-empty';
    detail.textContent = '从左侧选择歌曲，再点击具体难度导入';
    return;
  }
  detailMeta.textContent = `ID: ${song.id}`;
  detail.className = 'detail';
  const cover = song.illustration ? `<img class="cover" id="song-cover" src="${escapeHtml(song.illustration)}" alt="曲绘" loading="lazy" referrerpolicy="no-referrer">`
    : '<div class="cover placeholder">无曲绘</div>';
  const charts = visibleCharts(song);
  const flags = [...new Set(charts.flatMap(chart => specialResources(song, chart)))];
  const compatibility = flags.length
    ? `特殊资源：${flags.join('、')}。首版只打包普通谱面、音频和曲绘，效果尚未验证。`
    : '兼容状态：普通 JSON / PEC 谱面、独立音频和曲绘。';
  detail.innerHTML = cover
    + `<h2 class="d-title">${escapeHtml(song.name)}</h2>`
    + `<div class="d-meta">${metaRow('曲师', song.composer)}${metaRow('画师', song.illustrator)}`
    + `${metaRow('章节', [...song.chapters.values()].join('、'))}${metaRow('歌曲ID', song.id)}</div>`
    + `<div class="compatibility${flags.length ? ' warning' : ''}">${escapeHtml(compatibility)}</div>`
    + '<div class="section-label">选择难度后导入</div><div class="difficulty-list">'
    + visibleCharts(song).map(chart => {
      const label = levelLabel(chart);
      const charter = text(chart.charter, '未知谱师');
      return `<div class="difficulty-row"><div class="difficulty-info"><div class="difficulty-level">${escapeHtml(label)}</div>`
        + `<div class="difficulty-charter">谱师：${escapeHtml(charter)}</div></div><div class="difficulty-actions">`
        + `<button class="btn small-btn import-chart" data-chart-id="${escapeHtml(String(chart.id))}" type="button">导入</button>`
        + `<button class="btn small-btn download-chart" data-chart-id="${escapeHtml(String(chart.id))}" type="button">下载</button></div></div>`;
    }).join('') + '</div><div id="action-status" class="status-line" role="status"></div>';
  detail.querySelector('#song-cover')?.addEventListener('error', event => {
    event.currentTarget.replaceWith(Object.assign(document.createElement('div'), { className: 'cover placeholder', textContent: '曲绘加载失败' }));
  }, { once: true });
  for (const button of detail.querySelectorAll('.import-chart')) button.addEventListener('click', () => {
    const chart = charts.find(item => String(item.id) === button.dataset.chartId);
    if (chart) void importChart(song, chart);
  });
  for (const button of detail.querySelectorAll('.download-chart')) button.addEventListener('click', () => {
    const chart = charts.find(item => String(item.id) === button.dataset.chartId);
    if (chart) void downloadChart(song, chart);
  });
}

function selectSong(id) {
  state.selectedId = id;
  state.selected = state.songs.find(song => song.id === id) || null;
  renderList();
  renderDetail();
}

async function loadCatalog() {
  const sequence = ++state.catalogSequence;
  setCatalogLoading('正在读取 PhiTogether 目录...');
  try {
    const chapters = resultRows(await fetchJson(`${API_BASE}/chapters.json`))
      .filter(chapter => Array.isArray(chapter?.songsListUrls) && chapter.songsListUrls.length)
      .map(chapter => ({ id: String(chapter.id), name: chapterName(chapter), source: chapter }));
    if (!chapters.length) throw new Error('目录没有可用章节。');
    const chapterResults = await Promise.all(chapters.map(async chapter => {
      const rows = (await Promise.all(chapter.source.songsListUrls.map(url => fetchJson(new URL(url, API_BASE))))).flatMap(resultRows);
      return { chapter, rows };
    }));
    if (sequence !== state.catalogSequence) return;
    state.chapters = chapters;
    state.songs = mergeCatalog(chapterResults);
    if (state.selectedId && !state.songs.some(song => song.id === state.selectedId)) {
      state.selectedId = null;
    }
    state.selected = state.songs.find(song => song.id === state.selectedId) || null;
    renderChapterOptions();
    renderList();
    renderDetail();
  } catch (error) {
    if (sequence !== state.catalogSequence) return;
    state.chapters = [];
    state.songs = [];
    state.selected = null;
    state.selectedId = null;
    listMeta.textContent = '加载失败';
    list.innerHTML = `<div class="error">${escapeHtml(error.message || error)}<br><button class="btn retry" id="retry-btn" type="button">重试</button></div>`;
    document.getElementById('retry-btn')?.addEventListener('click', () => void loadCatalog());
    renderDetail();
  }
}

function setStatus(message, type = '') {
  const element = detail.querySelector('#action-status');
  if (!element) return;
  element.className = `status-line${type ? ` ${type}` : ''}`;
  element.textContent = message || '';
}

function setBusy(busy, message = '') {
  state.busy = busy;
  for (const button of detail.querySelectorAll('button')) button.disabled = busy;
  if (message) setStatus(message);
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
    const name = decodeURIComponent(new URL(url, API_BASE).pathname.split('/').pop() || '');
    const match = name.match(/\.[a-z\d]{1,8}$/i);
    if (match) return match[0].toLowerCase();
  } catch (_) { /* Use the fallback extension. */ }
  return fallback;
}

function filePath(kind, id, url, fallback, extensionOverride = '') {
  return `${kind}-${stablePart(id)}${extensionOverride || extension(url, fallback)}`;
}

function sourceFor(song, chart, path = filePath('chart', chart.id, chart.chart, '.json')) {
  return { provider: 'phitogether', id: chart.id, name: song.name, level: levelLabel(chart), path };
}

function urlBasename(url) {
  try { return decodeURIComponent(new URL(url, API_BASE).pathname.split('/').pop() || ''); } catch (_) { return ''; }
}

function replaceQuoted(textValue, oldValue, newValue) {
  if (!oldValue || oldValue === newValue) return textValue;
  return textValue.replaceAll(JSON.stringify(oldValue), JSON.stringify(newValue));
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

async function prepareChart(chart, song, musicPath, imagePath, progress) {
  progress('正在下载谱面文件…');
  const original = await fetchImportBlob(new URL(chart.chart, API_BASE));
  const buffer = await original.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) throw new Error('该难度是压缩资源，首版暂不支持直接导入。');
  const chartText = new TextDecoder().decode(bytes);
  let json = false;
  try { JSON.parse(chartText); json = true; } catch (_) { /* PEC uses plain text. */ }
  const chartPath = filePath('chart', chart.id, chart.chart, '.json', json ? '.json' : '.pec');
  let blob = original;
  if (json) {
    let rewritten = chartText;
    const references = resourceReferences(chartText);
    references.music.add(urlBasename(song.song));
    references.image.add(urlBasename(song.illustration));
    for (const reference of references.music) rewritten = replaceQuoted(rewritten, reference, musicPath);
    for (const reference of references.image) rewritten = replaceQuoted(rewritten, reference, imagePath);
    blob = new Blob([rewritten], { type: 'application/json' });
  }
  return { path: chartPath, blob };
}

async function buildPackage(song, chart, progress) {
  if (!chart.chart || !song.song) throw new Error('该难度缺少谱面或音乐地址。');
  if (!globalThis.JSZip) throw new Error('压缩组件尚未加载，请刷新页面重试。');
  const musicPath = filePath('song', song.id, song.song, '.mp3');
  const imagePath = song.illustration ? filePath('image', song.id, song.illustration, '.jpg') : '';
  const [music, image] = await Promise.all([
    fetchImportBlob(new URL(song.song, API_BASE)),
    imagePath ? fetchImportBlob(new URL(song.illustration, API_BASE)) : null,
  ]);
  const chartFile = await prepareChart(chart, song, musicPath, imagePath, progress);
  const info = [
    '#', `Chart: ${chartFile.path}`, `Song: ${musicPath}`, `Picture: ${imagePath}`,
    `Name: ${song.name}`, `Level: ${levelLabel(chart)}`, `Composer: ${text(song.composer)}`,
    `Charter: ${text(chart.charter)}`, `Illustrator: ${text(song.illustrator)}`,
  ].join('\n');
  const zip = new globalThis.JSZip();
  zip.file(chartFile.path, chartFile.blob);
  zip.file(musicPath, music);
  if (image) zip.file(imagePath, image);
  zip.file('info.txt', info);
  progress('正在整理谱面包…');
  return { blob: await zip.generateAsync({ type: 'blob', compression: 'STORE' }), path: chartFile.path };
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

function packageName(song, chart) {
  return `${safeName(song.name)}-${safeName(chart.id)}.pez`;
}

async function downloadChart(song, chart) {
  if (state.busy) return;
  try {
    setBusy(true, '正在准备谱面包…');
    const result = await buildPackage(song, chart, message => setStatus(message));
    downloadBlob(result.blob, packageName(song, chart));
    setStatus(`下载已开始：${packageName(song, chart)}`, 'ok');
  } catch (error) {
    setStatus(`下载失败：${error.message || error}`, 'err');
    void phiNotice('下载失败', error.message || String(error));
  } finally {
    setBusy(false);
  }
}

async function importChart(song, chart) {
  if (state.busy) return;
  try {
    setBusy(true, '正在检查本地谱面库…');
    const provisional = sourceFor(song, chart);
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
      const built = await buildPackage(song, chart, message => setStatus(message));
      // The ZIP reader keeps the outer package name in extracted paths. Keep the
      // provenance path identical to the path that importRecord fingerprints.
      const source = sourceFor(song, chart, `${packageName(song, chart)}/${built.path}`);
      setStatus('正在导入到模拟器…');
      result = await sendChartToSimulator(built.blob, packageName(song, chart), embedded, [source], message => setStatus(message));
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

function applySearch() {
  state.query = searchInput.value.trim();
  renderList();
  if (!filteredSongs().some(song => song.id === state.selectedId)) {
    state.selectedId = null;
    state.selected = null;
    renderDetail();
  }
}

searchButton.addEventListener('click', applySearch);
searchInput.addEventListener('keydown', event => { if (event.key === 'Enter') applySearch(); });
chapterSelect.addEventListener('change', () => {
  state.chapter = chapterSelect.value;
  renderList();
  if (!filteredSongs().some(song => song.id === state.selectedId)) {
    state.selectedId = null;
    state.selected = null;
    renderDetail();
  }
});
refreshButton.addEventListener('click', () => void loadCatalog());
void loadCatalog();
