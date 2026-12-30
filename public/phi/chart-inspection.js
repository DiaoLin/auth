import { reader } from './chart-reader-core.js';
import { fingerprintCharts } from './chart-fingerprint.js';
import './reader--CjyLCZ8z.js';

function isArchive(path, buffer) {
  const header = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 4));
  return /\.(zip|pez|psz)$/i.test(path) || (header[0] === 0x50 && header[1] === 0x4b &&
    ((header[2] === 3 && header[3] === 4) || (header[2] === 5 && header[3] === 6)));
}

export async function inspectChartFiles(files, { fingerprint = false, digest, sources, metadataOnly = false }, unpack) {
  const entries = [];
  let hasArchive = false;
  async function inspect(file) {
    const entry = await reader.read({ ...file }, { deferMedia: true });
    if (entry.deferred || entry.type === 'unknown') entry.file = file;
    entries.push(entry);
  }

  for (const { path, blob } of files) {
    const buffer = await blob.arrayBuffer();
    if (isArchive(path, buffer)) {
      hasArchive = true;
      let items;
      try {
        items = await unpack({ pathname: path, buffer });
      } catch (error) {
        throw new Error(`无法解压 ${path}：${error.message || error}`);
      }
      for (const item of items) await inspect(item);
    } else {
      await inspect({ pathname: path, buffer });
    }
  }
  const metadata = fingerprint ? await fingerprintCharts({ entries }, digest, sources) : undefined;
  return metadataOnly ? { metadata } : { entries, hasArchive, metadata };
}
