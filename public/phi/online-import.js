import { findCharts, listCharts, packageDigest, readCompleteChart, updateChartMetadata } from './chart-library.js';
import { sameSource, strongSourceKey, titleKey } from './chart-identity.js';
import { showPhiDialog } from './dialog.js';

function downloadError(error) {
  if (error.name === 'TimeoutError') return '请求超时';
  if (error.name === 'TypeError') return '网络连接失败或请求被浏览器拦截';
  return error.message || String(error);
}

async function hasZipEnd(blob) {
  const endRecordSize = 22;
  const maxCommentSize = 0xffff;
  const tail = new DataView(await blob.slice(-endRecordSize - maxCommentSize).arrayBuffer());
  // The ZIP comment follows the end-of-central-directory record and can be empty.
  for (let offset = tail.byteLength - endRecordSize; offset >= 0; offset--) {
    if (tail.getUint32(offset, true) === 0x06054b50 &&
        offset + endRecordSize + tail.getUint16(offset + 20, true) <= tail.byteLength) return true;
  }
  return false;
}

async function downloadPhiraPackage(url, proxy = false) {
  const response = await fetch(url, {
    redirect: proxy ? 'error' : 'follow', cache: 'reload', signal: AbortSignal.timeout?.(90000),
  });
  if (!response.ok || response.status === 206) {
    const detail = proxy && !response.ok ? await response.json().catch(() => null) : null;
    throw new Error(`HTTP ${response.status}${detail?.error ? `，${detail.error}` : ''}`);
  }
  if (response.headers.has('content-range')) throw new Error('服务器只返回了部分文件');
  const blob = await response.blob();
  if (!blob.size) throw new Error('文件为空');
  if (!await hasZipEnd(blob)) {
    if (/^(text\/html|application\/json)\b/i.test(blob.type)) throw new Error('服务器返回了网页或错误信息');
    throw new Error(`ZIP 文件缺少完整的中央目录结束记录（收到 ${blob.size} 字节）`);
  }
  return blob;
}

export async function fetchPhiraChart(file) {
  if (!file) throw new Error('该谱面没有可用的文件链接。');
  const url = new URL(file, 'https://phira.5wyxi.com');
  let proxyError;
  try {
    const proxyUrl = `/api/phira/file?url=${encodeURIComponent(url.href)}`;
    return await downloadPhiraPackage(proxyUrl, true);
  } catch (error) {
    proxyError = downloadError(error);
  }

  try {
    return await downloadPhiraPackage(url);
  } catch (error) {
    throw new Error(`Phira 代理下载失败（${proxyError}）。Phira 直连下载失败（${downloadError(error)}）。`, { cause: error });
  }
}

export function packageVersion(checksum) {
  if (typeof checksum === 'string' && /^[a-f\d]{64}$/i.test(checksum)) {
    return { kind: 'package-sha256', value: checksum.toLowerCase() };
  }
}

function compareVersions(current, saved) {
  if (!current || current.kind !== saved?.kind) return 'unknown';
  return current.value === saved.value ? 'same' : 'different';
}

async function findChecksumMatches(checksum) {
  const indexed = await findCharts('digest', checksum);
  if (indexed.length) return indexed;
  // A standalone downloader may be the first page opened after an upgrade. A trusted package
  // checksum can match old bytes without opening an archive or decoding any of its resources.
  for (const item of await listCharts()) {
    if (item.indexed || Object.hasOwn(item, 'digest')) continue;
    const record = await readCompleteChart(item);
    if (!record) continue;
    const digest = await packageDigest(record);
    await updateChartMetadata(item.key, { digest });
    if (digest === checksum) return [{ ...item, digest }];
  }
  return [];
}

export async function chooseLocal({ title, message, matches, continueLabel, defaultLocal = true }) {
  const choices = matches.map(({ metadata, path }, index) => {
    if (matches.length === 1) return [String(index), '使用本地副本'];
    const label = `${metadata.name}${path ? ` · ${path}` : ''}`;
    return [String(index), `使用本地副本 ${index + 1}：${label}`];
  });
  choices.push(['continue', continueLabel]);
  const choice = await showPhiDialog({ title, message, choices, defaultChoice: defaultLocal && matches.length ? '0' : 'continue' });
  if (choice === null) return { action: 'cancel' };
  if (choice === 'continue') return { action: 'continue' };
  const { metadata, path } = matches[Number(choice)];
  return { action: 'local', key: metadata.key, path };
}

export async function checkOnlineImport(source = {}) {
  const official = source.provider === 'official';
  const identity = strongSourceKey(source);
  const title = titleKey(source);
  const checksum = source.version?.kind === 'package-sha256' ? source.version.value : null;
  if (!identity && !title && !checksum) {
    // No comparable metadata; check that the local index is available before downloading.
    await findCharts('sourceKeys', '');
    return { action: 'continue' };
  }
  const [identified, exact, weak] = await Promise.all([
    identity && !official ? findCharts('sourceKeys', identity) : [],
    checksum ? findChecksumMatches(checksum) : [],
    title ? findCharts('titles', title) : [],
  ]);
  const matches = [];
  const seen = new Set();
  for (const metadata of [...exact, ...identified, ...weak]) {
    if (seen.has(metadata.key)) continue;
    seen.add(metadata.key);
    const guaranteedBytes = checksum && metadata.digest === checksum;
    if (metadata.incomplete || (metadata.indexed && !metadata.charts?.length) ||
        (!guaranteedBytes && !metadata.charts?.length) || !await readCompleteChart(metadata)) continue;
    const links = metadata.sources?.filter(saved => sameSource(source, saved)) || [];
    const same = links.find(saved => compareVersions(source.version, saved.version) === 'same');
    const link = same || links.at(-1);
    const weakMatch = title && [...(metadata.charts || []), ...(metadata.sources || [])].find(chart => titleKey(chart) === title);
    const path = (link || weakMatch)?.path || metadata.charts?.[0]?.path;
    const version = guaranteedBytes || official && link ? 'same'
      : link ? compareVersions(source.version, link.version) : 'weak';
    matches.push({ metadata, path, version, guaranteedBytes });
  }
  const same = matches.filter(match => match.version === 'same');
  if (same.length) {
    const decision = await chooseLocal({ title: official ? '本地已有此官谱' : '本地已有同版本',
      message: `本地已有可用的${official ? '官谱' : '同版本谱面包'}：${same.map(match => match.metadata.name).join('、')}。`,
      matches: same, continueLabel: '重新下载' });
    const match = same.find(item => item.metadata.key === decision.key);
    if (match?.guaranteedBytes && identity && !match.metadata.sources?.some(saved => sameSource(source, saved) &&
        compareVersions(source.version, saved.version) === 'same')) {
      await updateChartMetadata(decision.key, { sources: [{ ...source, path: decision.path }] });
    }
    return decision;
  }
  const identifiedMatches = matches.filter(match => match.version !== 'weak');
  if (identifiedMatches.length) {
    const unknown = identifiedMatches.some(match => match.version === 'unknown');
    const different = identifiedMatches.some(match => match.version === 'different');
    const packages = identifiedMatches.map(({ metadata, version }, index) =>
      `${index + 1}. ${metadata.name}（${version === 'unknown' ? '版本未知' : '与线上版本不同'}）`);
    return chooseLocal({ title: unknown && different ? '本地有多个谱面版本' : unknown ? '无法确认谱面版本' : '线上与本地版本不同',
      message: `找到了同一来源的本地谱面：\n${packages.join('\n')}`,
      matches: identifiedMatches, continueLabel: '下载线上版本' });
  }
  if (matches.length) return chooseLocal({ title: '可能重复',
    message: `曲名与难度相近，无法确认内容相同。\n本地谱面包：${matches.map(match => match.metadata.name).join('、')}。`,
    matches, continueLabel: '下载线上版本', defaultLocal: false });
  return { action: 'continue' };
}
