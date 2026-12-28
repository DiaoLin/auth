import { sha256 } from './chart-library.js';
import { fallbackAsset } from './chart-resources.js';

const encoder = new TextEncoder();
const folderOf = path => path.slice(0, path.lastIndexOf('/') + 1);

function fingerprint(value) {
  const json = JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
  return sha256(encoder.encode(json));
}

export function fingerprintChartShape(chart, offset = 0) {
  return fingerprint({ ...chart, offset: chart.offset + offset / 1000 || 0 });
}

export async function fingerprintCharts({ entries }, digest) {
  const info = entries.flatMap(entry => entry.type === 'info' ? entry.data : entry.info || []);
  const lines = entries.flatMap(entry => entry.type === 'line' ? entry.data : entry.line || []);
  const assets = new Map();
  const charts = [];
  const effects = [];
  const paths = new Set();
  let ambiguous = false;
  let incomplete = false;
  for (const entry of entries) {
    if (paths.has(entry.pathname)) ambiguous = true;
    paths.add(entry.pathname);
    if (entry.file) assets.set(entry.pathname, { type: entry.type, hash: await sha256(entry.file.buffer),
      ...(entry.type === 'unknown' ? { path: entry.pathname } : {}) });
    if (entry.type === 'shader') assets.set(entry.pathname, { type: entry.type, hash: await fingerprint(entry.data) });
  }

  for (const entry of entries.filter(entry => entry.type === 'extra')) {
    let effect = entry.data;
    try {
      const json = JSON.parse(effect);
      if (Array.isArray(json?.effects)) {
        for (const item of json.effects) {
          if (typeof item?.shader !== 'string') continue;
          const path = item.shader.replace(/^\/+/, '');
          const basename = path.split('/').at(-1);
          const shaders = [...assets].filter(([, asset]) => asset.type === 'shader');
          const match = [path, basename].map(key => shaders.find(([name]) => key === name)).find(Boolean)
            || shaders.find(([name]) => name.endsWith('/' + basename));
          if (match) item.shader = { hash: match[1].hash };
        }
      }
      effect = json;
    } catch {
      // Preserve even malformed effect files in the comparison.
    }
    const hash = await fingerprint(effect);
    effects.push({ path: entry.pathname, hash });
  }

  const keysOf = type => [...assets].filter(([, asset]) => asset.type === type).map(([path]) => path);
  const sounds = keysOf('media');
  const images = keysOf('image');
  function asset(path, candidates) {
    if (!path) return null;
    if (candidates.includes(path)) return assets.get(path).hash;
    incomplete = true;
    return { missing: path };
  }

  for (const entry of entries.filter(entry => entry.type === 'chart')) {
    const path = entry.pathname;
    const settings = Object.assign({}, ...info.filter(row => row.chart === path.trim()).map(row =>
      Object.fromEntries(Object.entries(row).filter(([, value]) => value != null))));
    const { name, level, offset = 0, aspectRatio, noteScale, backgroundDim } = settings;
    const shape = await fingerprintChartShape(entry.data, offset);
    const pick = (type, candidates) => {
      // The simulator applies the last reference that resolves, with a same-folder fallback.
      const refs = info.filter(row => row.chart === path.trim() && row[type]).map(row => row[type]);
      const ref = refs.findLast(name => candidates.includes(name));
      if (refs.length && !ref) return asset(refs.at(-1), candidates);
      return asset(ref ?? fallbackAsset(path, candidates), candidates);
    };
    const lineSettings = lines.filter(row => row.chart === path).map(({ chart, image, ...rest }) => ({ ...rest, image: asset(image, images) }));
    const activeEffect = effects.find(effect => effect.path.startsWith(folderOf(path))) ?? effects[0];
    const signature = await fingerprint({ shape, audio: pick('music', sounds), background: pick('image', images),
      lines: lineSettings, effect: activeEffect?.hash, aspectRatio, noteScale, backgroundDim });
    charts.push({ path, name, level, shape, signature });
  }

  // Include unused assets as well, and keep the multiplicity of charts and resources.
  const resources = [...assets.values(), ...effects.map(({ hash }) => ({ type: 'extra', hash }))];
  const content = charts.length && !ambiguous && charts[0].shape ? await fingerprint({
    charts: charts.map(chart => chart.signature).sort(),
    resources: resources.map(({ type, path, hash }) => JSON.stringify([type, path, hash])).sort(),
  }) : undefined;
  return { indexed: true, digest, content, charts, incomplete };
}
