import { j as parseCsv } from './index-BZ9Z45l5.js';
import { downloadRecord, fetchImportBlob, importOnlineFiles } from './import-bridge.js';
import { phiInput } from './dialog.js';

const resourceHost = atob('aHR0cHM6Ly9iay0xMzAyMTcxMzY0LmNvcy5hcC1zaGFuZ2hhaS5teXFjbG91ZC5jb20v');

async function fetchCsv(url, optional = false) {
  const response = await fetch(url, { signal: AbortSignal.timeout?.(30000) });
  if (optional && !response.ok) return [];
  if (!response.ok) throw new Error(`读取 ${url} 失败（HTTP ${response.status}）。`);
  return parseCsv(await response.text());
}

function csvFile(path, rows) {
  const headers = [...new Set(rows.flatMap(Object.keys))];
  const quote = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
  const content = [headers.map(quote).join(','), ...rows.map(row => headers.map(key => quote(row[key])).join(','))];
  return { path, blob: new Blob([content.join('\n')]) };
}

async function importUrl(value) {
  const input = value || await phiInput('在线资源', '请输入资源URL');
  if (!input?.trim()) return hook.sendText('未输入URL，已取消操作');
  let url;
  let rows;
  let lines;
  const paths = new Map();
  function resourcePath(reference) {
    if (!reference) return;
    const absolute = new URL(reference, url);
    if (!paths.has(absolute.href)) {
      const basename = decodeURIComponent(absolute.pathname.split('/').pop() || 'resource');
      paths.set(absolute.href, { path: `${paths.size}-${basename.replace(/[\\/]/g, '_')}`, url: absolute });
    }
    return paths.get(absolute.href).path;
  }
  function normalize(row) {
    return { ...row, Chart: resourcePath(row.Chart), Music: resourcePath(row.Music), Image: resourcePath(row.Image) };
  }

  return importOnlineFiles(async () => {
    url = new URL(input.trim(), resourceHost);
    if (/\.(zip|pez|psz)$/i.test(url.pathname)) return [{}];
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    [rows, lines] = await Promise.all([fetchCsv(new URL('info.csv', url)), fetchCsv(new URL('line.csv', url), true)]);
    rows = rows.filter(row => row.Chart).map(normalize);
    lines = lines.filter(row => row.Chart).map(normalize);
    const charts = new Map();
    for (const row of [...rows, ...lines]) if (!charts.has(row.Chart)) {
      // Directory URLs and CSV paths are mutable and do not identify a stable chart or version.
      charts.set(row.Chart, { name: row.Name, level: row.Level, path: row.Chart });
    }
    return [...charts.values()];
  }, async charts => {
    if (!rows) return downloadRecord(url);
    const selectedPaths = new Set(charts.map(chart => chart.path));
    const infoRows = rows.filter(row => selectedPaths.has(row.Chart));
    const lineRows = lines.filter(row => selectedPaths.has(row.Chart));
    const resources = new Set([...selectedPaths, ...[...infoRows, ...lineRows].flatMap(row => [row.Music, row.Image])]);
    const files = await Promise.all([...paths.values()].filter(file => resources.has(file.path))
      .map(async ({ path, url }) => ({ path, blob: await fetchImportBlob(url) })));
    if (infoRows.length) files.push(csvFile('info.csv', infoRows));
    if (lineRows.length) files.push(csvFile('line.csv', lineRows));
    return { name: infoRows[0]?.Name || url.pathname.split('/').filter(Boolean).at(-1) || '在线谱面包', files };
  });
}

export default hook.define({ name: 'Online Resource', description: 'Provides online resource',
  contents: [{ type: 'command', meta: ['/a', importUrl] }] });
