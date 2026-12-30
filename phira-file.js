import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const allowedHosts = new Set([
  'phira.5wyxi.com',
  'phira-cdn.5wyxi.com',
  'api.phira.cn',
  'files.phira.cn',
]);
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

function isAllowed(url) {
  return /^https?:$/.test(url.protocol) && allowedHosts.has(url.hostname)
    && !url.port && !url.username && !url.password;
}

export async function proxyPhiraFile(req, res) {
  const raw = String(req.query.url || '').trim();
  if (!raw) return res.status(400).json({ ok: false, error: 'missing url' });
  let url;
  try { url = new URL(raw); } catch { return res.status(400).json({ ok: false, error: 'bad url' }); }
  if (!isAllowed(url)) return res.status(400).json({ ok: false, error: 'host not allowed' });

  const controller = new AbortController();
  const onClose = () => controller.abort();
  const timer = setTimeout(() => {
    controller.abort(new DOMException('Phira upstream timed out', 'TimeoutError'));
  }, 75_000);
  res.once('close', onClose);
  try {
    let upstream;
    for (let redirects = 0; ; redirects++) {
      upstream = await fetch(url, {
        method: req.method,
        redirect: 'manual',
        headers: { 'User-Agent': 'sim-phi-phira-proxy' },
        signal: controller.signal,
      });
      if (!redirectStatuses.has(upstream.status)) break;
      const location = upstream.headers.get('location');
      await upstream.body?.cancel();
      if (!location || redirects === 5) throw new Error('invalid upstream redirect');
      url = new URL(location, url);
      if (!isAllowed(url)) throw new Error('upstream redirect host not allowed');
    }

    // This endpoint requests a whole file. An upstream 206 must not become a cacheable 200.
    if (!upstream.ok || upstream.status === 206) {
      await upstream.body?.cancel();
      return res.status(502).json({ ok: false, error: `upstream ${upstream.status}` });
    }
    if (req.method !== 'HEAD' && !upstream.body) {
      return res.status(502).json({ ok: false, error: 'empty upstream response' });
    }
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/octet-stream');
    const length = upstream.headers.get('content-length');
    // Fetch decodes compressed responses, so their upstream length describes different bytes.
    const encoding = upstream.headers.get('content-encoding');
    if (length && (!encoding || encoding === 'identity')) res.setHeader('Content-Length', length);
    const disposition = upstream.headers.get('content-disposition');
    if (disposition) res.setHeader('Content-Disposition', disposition);
    res.setHeader('Cache-Control', 'public, max-age=3600');

    if (req.method === 'HEAD') return res.end();
    await pipeline(Readable.fromWeb(upstream.body), res);
  } catch (error) {
    if (res.destroyed) return;
    console.error('[phira-proxy]', error);
    if (error.name === 'TimeoutError') return res.status(504).json({ ok: false, error: 'upstream timeout' });
    res.status(502).json({ ok: false, error: 'proxy failed' });
  } finally {
    clearTimeout(timer);
    res.off('close', onClose);
  }
}
