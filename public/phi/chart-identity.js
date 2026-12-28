const normalize = text => String(text ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

export function titleKey({ name, level }) {
  const title = normalize(name);
  const difficulty = normalize(level);
  if (!title || !difficulty || difficulty === '-') return;
  const code = difficulty.match(/(?:^|[^a-z])(ez|hd|in|at|sp|legacy)(?=$|[^a-z]|lv\.)/)?.[1];
  return JSON.stringify([title, code || difficulty]);
}

export function sourceKey({ provider, id }) {
  return JSON.stringify([provider, String(id)]);
}

export function strongSourceKey(source) {
  return source.provider === 'official' ? titleKey(source) : source.provider && source.id != null ? sourceKey(source) : undefined;
}

// Source provenance is required on both sides; a title on its own is only a hint.
export function sameSource(a, b) {
  const key = strongSourceKey(a);
  return Boolean(key && a.provider === b.provider && key === strongSourceKey(b));
}

export function chartSnapshot(metadata, chart) {
  const charts = metadata.charts || [chart];
  const sources = (metadata.sources || []).filter(source => source.provider === 'phira' ||
    (source.path ? source.path === chart.path : charts.length === 1 || titleKey(chart) && titleKey(chart) === titleKey(source)));
  return {
    name: chart.name || (charts.length === 1 && sources[0]?.name) || chart.path || metadata.name,
    level: chart.level || (charts.length === 1 && sources[0]?.level) || '',
    libraryKey: metadata.key,
    path: chart.path,
    relativePath: metadata.digest && chart.path.startsWith(`${metadata.name}/`) ? chart.path.slice(metadata.name.length + 1) : chart.path,
    fingerprint: chart.shape,
    signature: chart.signature,
    packageDigest: metadata.digest,
    sources,
    multiple: charts.length > 1,
    uniqueFingerprint: Boolean(chart.shape && charts.filter(item => item.shape === chart.shape).length === 1),
  };
}

export function memoryChartSnapshot(path, name, level, fileId) {
  return { path, name: name || path, level, libraryKey: fileId && `memory:${fileId}`, sources: [] };
}

export function playableMatch(a, b) {
  const samePath = (a.relativePath || a.path) === (b.relativePath || b.path);
  if (a.libraryKey && a.libraryKey === b.libraryKey) return a.path === b.path ? 4 : 0;
  if (a.packageDigest && a.packageDigest === b.packageDigest) return samePath ? 4 : 0;
  const sameContent = Boolean(a.fingerprint && a.fingerprint === b.fingerprint);
  const uniqueContent = sameContent && a.uniqueFingerprint && b.uniqueFingerprint;
  for (const source of a.sources) {
    if (!b.sources.some(other => sameSource(source, other))) continue;
    if (source.provider !== 'phira' || !a.multiple && !b.multiple) return 3;
    if (uniqueContent) return samePath ? 3 : 2;
    if (samePath) return 1;
  }
  if (a.sources.length && b.sources.length) return 0;
  if (sameContent && samePath) return 3;
  return uniqueContent ? 2 : 0;
}

export function chartVersion(chart) {
  if (chart.sources.some(source => source.provider === 'official' && strongSourceKey(source))) return 'official';
  const phira = chart.sources.find(source => source.provider === 'phira');
  const checksum = chart.packageDigest || phira?.version?.value;
  if (phira) return checksum ? `包 ${checksum}` : chart.signature ? `内容 ${chart.signature}` : null;
  if (chart.signature) return `内容 ${chart.signature}`;
  return checksum ? `包 ${checksum}` : null;
}

export function sameChartVersion(a, b) {
  if (a.sources.some(source => source.provider === 'official' && b.sources.some(other => sameSource(source, other)))) return true;
  if (a.packageDigest && a.packageDigest === b.packageDigest) return true;
  const usesPackage = [...a.sources, ...b.sources].some(source => source.provider === 'phira');
  if (usesPackage && a.packageDigest && b.packageDigest) return a.packageDigest === b.packageDigest;
  const version = chartVersion(a);
  return Boolean(version && version === chartVersion(b) || a.libraryKey && a.libraryKey === b.libraryKey);
}

export function versionLabel(chart) {
  const version = chartVersion(chart);
  return version === 'official' ? '官谱' : version ? version.slice(0, 14) : '版本未知';
}
