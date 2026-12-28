const ADBLOCK_PATTERNS = [
    "googlesyndication.com",
    "googleadservices.com",
    "doubleclick.net",
    "adnxs.com",
    "amazon-adsystem.com",
    "rubiconproject.com",
    "pubmatic.com",
    "criteo.com",
    "openx.net",
    "taboola.com",
    "outbrain.com",
    "moatads.com",
    "casalemedia.com",
    "adsafeprotected.com",
    "chartbeat.com",
    "scorecardresearch.com",
    "quantserve.com",
    "krxd.net",
    "demdex.net",
    "advertising.com",
    "adtechus.com",
    "unityads.unity3d.com",
    "facebook.com/tr",
    "facebook.com/ads",
    "graph.facebook.com/pixel",
    "ads-api.twitter.com",
    "analytics.twitter.com",
    "youtube.com/api/stats/ads",
    "youtube.com/pagead",
    "youtube.com/get_midroll",
];

function isAdBlocked(url) {
    const urlStr = url.toString();
    return ADBLOCK_PATTERNS.some(p => urlStr.includes(p));
}

const swPath = self.location.pathname;
const basePath = swPath.substring(0, swPath.lastIndexOf('/') + 1);
self.basePath = basePath;

self.$scramjet = {
    files: {
        wasm: basePath + "vendor/scramjet.wasm.wasm",
        sync: location.origin + basePath + "vendor/scramjet.sync.js",
    }
};

importScripts(basePath + "vendor/scramjet.all.js");
importScripts(basePath + "vendor/bare-mux-index.js");

const { ScramjetServiceWorker } = $scramjetLoadWorker();
const scramjet = new ScramjetServiceWorker({
    prefix: basePath + "scramjet/"
});

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", event => {
    if (isAdBlocked(event.request.url)) {
        event.respondWith(new Response(null, { status: 204 }));
        return;
    }
    event.respondWith((async () => {
        await scramjet.loadConfig();
        if (scramjet.route(event)) return scramjet.fetch(event);
        return fetch(event.request);
    })());
});
