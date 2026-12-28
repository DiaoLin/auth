import { fetchImportBlob, importOnlineFiles } from './import-bridge.js';
import { phiInput } from './dialog.js';

const api = 'https://api.phizone.cn';
const title = 'PhiZone API v0.9.0';

async function metadata(path) {
  const response = await fetch(api + path, { signal: AbortSignal.timeout?.(30000) });
  if (!response.ok) throw new Error(`PhiZone 请求失败（HTTP ${response.status} ${response.statusText}）。`);
  return (await response.json()).data;
}

function fileName(url) {
  return decodeURIComponent(new URL(url, api).pathname.split('/').pop());
}

function importCharts(getCatalog) {
  let song;
  return importOnlineFiles(async () => {
    const catalog = await getCatalog();
    song = catalog.song;
    const available = catalog.charts.filter(chart => chart.file);
    return available.map(chart => ({
      provider: 'phizone', id: chart.id, name: song.title, level: `${chart.level} Lv.${0 | chart.difficulty}`,
      path: (available.length > 1 ? `${encodeURIComponent(chart.id)}/` : '') + fileName(chart.file), url: chart.file,
      charter: chart.authorName?.replace(/\[PZUser:\d+:([^\]]+?)(:PZRT)?\]/g, '$1'),
    }));
  }, async charts => {
    const files = new Map();
    function add(path, url) {
      if (files.has(path) && files.get(path) !== url) throw new Error(`PhiZone 资源文件名冲突：${path}`);
      files.set(path, url);
    }
    const music = song.file ? fileName(song.file) : '';
    const image = song.illustration ? fileName(song.illustration) : '';
    if (music) add(music, song.file);
    if (image) add(image, song.illustration);
    const info = [];
    for (const chart of charts) {
      const assets = await metadata(`/charts/${encodeURIComponent(chart.id)}/assets/?perpage=-1`);
      const folder = chart.path.slice(0, chart.path.lastIndexOf('/') + 1);
      for (const asset of assets || []) add(folder + asset.name, asset.file);
      add(chart.path, chart.url);
      info.push(['#', `Name: ${song.title}`, `Song: ${music}`, `Picture: ${image}`, `Chart: ${chart.path}`,
        `Level: ${chart.level}`, `Composer: ${song.authorName || ''}`, `Charter: ${chart.charter || ''}`,
        `Illustrator: ${song.illustrator || ''}`, `Offset: ${chart.id === '2eb9e940-4350-4509-a244-068abd937f44' ? -50 : 0}`].join('\n'));
    }
    const resources = await Promise.all([...files].map(async ([path, url]) => ({ path, blob: await fetchImportBlob(new URL(url, api)) })));
    return { name: song.title, files: [...resources, { path: 'info.txt', blob: new Blob([info.join('\n')]) }] };
  });
}

async function songCommand(value) {
  const id = value || await phiInput(title, '请输入歌曲ID');
  if (!id) return hook.sendText('未输入歌曲ID，已取消操作');
  return importCharts(async () => {
    const [song] = await metadata(`/songs/?perpage=1&page=${0 | id}`) || [];
    if (!song) throw new Error(`歌曲ID ${id} 对应的谱面不存在。`);
    const charts = await metadata(`/songs/${encodeURIComponent(song.id)}/charts/`) || [];
    if (!charts.some(chart => chart.file)) throw new Error(`歌曲ID ${id} 对应的谱面不存在。`);
    return { song, charts };
  });
}

async function chartCommand(value) {
  const id = value || await phiInput(title, '请输入谱面ID');
  if (!id) return hook.sendText('未输入谱面ID，已取消操作');
  return importCharts(async () => {
    const [chart] = await metadata(`/charts/?perpage=1&page=${0 | id}`) || [];
    if (!chart?.file) throw new Error(`谱面ID ${id} 对应的谱面不存在。`);
    return { song: await metadata(`/songs/${encodeURIComponent(chart.songId)}/`), charts: [chart] };
  });
}

function randomCommand() {
  return importCharts(async () => {
    const chart = await metadata('/charts/random/?rangeFormat=0&rangeFormat=1');
    if (!chart?.file) throw new Error('没有找到可用的随机谱面。');
    return { song: await metadata(`/songs/${encodeURIComponent(chart.songId)}/`), charts: [chart] };
  });
}

export default hook.define({ name: 'PhiZone', description: 'PhiZone API',
  contents: [['/pz', songCommand], ['/pzs', songCommand], ['/pzc', chartCommand], ['/random', randomCommand]]
    .map(meta => ({ type: 'command', meta })) });
