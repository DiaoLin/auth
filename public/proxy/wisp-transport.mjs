function openWisp(url) {
    return new Promise((resolve, reject) => {
        const socket = new WebSocket(url);
        const finish = firstPacket => {
            clearTimeout(timer);
            socket.onmessage = socket.onerror = socket.onclose = null;
            if (firstPacket) {
                resolve({ socket, firstPacket });
                return;
            }
            socket.close();
            reject(new Error('Wisp WebSocket failed to connect'));
        };
        const timer = setTimeout(finish, 3000);
        socket.binaryType = 'arraybuffer';
        socket.onmessage = ({ data }) => {
            // Epoxy uses Wisp v1. A ready server sends CONTINUE on stream 0.
            if (!(data instanceof ArrayBuffer) || data.byteLength !== 9) return finish();
            const packet = new DataView(data);
            finish(packet.getUint8(0) === 0x03 && packet.getUint32(1, true) === 0 ? data : null);
        };
        socket.onerror = socket.onclose = () => finish();
    });
}

export async function pingWispServer(url) {
    const start = performance.now();
    try {
        const { socket } = await openWisp(url);
        socket.close();
        return { success: true, latency: Math.round(performance.now() - start) };
    } catch {
        return { success: false, latency: null };
    }
}

export async function findAvailableWisp(urls) {
    try {
        return await Promise.any(urls.map(async url => {
            const { socket } = await openWisp(url);
            socket.close();
            return url;
        }));
    } catch {
        return null;
    }
}

// Epoxy can keep a pending HTTP request after its relay socket closes. Give the
// fetch a separate disconnect signal and keep the handshake packet for Epoxy.
async function connectWisp(url, disconnect) {
    disconnect.signal.throwIfAborted();
    const { socket, firstPacket } = await openWisp(url);
    const read = new ReadableStream({
        start(controller) {
            controller.enqueue(firstPacket);
            socket.onmessage = ({ data }) => controller.enqueue(data);
            socket.onclose = socket.onerror = () => {
                socket.onmessage = socket.onerror = socket.onclose = null;
                const error = new Error('Wisp WebSocket disconnected');
                disconnect.abort(error);
                controller.error(error);
                socket.close();
            };
        },
        cancel: () => socket.close(),
    });
    const write = new WritableStream({
        write: data => socket.send(data),
        close: () => socket.close(),
        abort: () => socket.close(),
    });
    return { read, write };
}

async function requestThrough({ epoxy, signal }, args) {
    signal.throwIfAborted();
    let onDisconnect;
    const disconnected = new Promise((_, reject) => {
        onDisconnect = () => reject(signal.reason);
        signal.addEventListener('abort', onDisconnect, { once: true });
    });
    try {
        return await Promise.race([epoxy.request(...args), disconnected]);
    } finally {
        signal.removeEventListener('abort', onDisconnect);
    }
}

export default class WispTransport {
    constructor({ wisp, fallbackUrls }) {
        this.wisp = wisp;
        this.fallbackUrls = fallbackUrls;
        this.transport = null;
        this.connecting = null;
    }

    get ready() {
        return this.transport !== null;
    }

    init() {
        return this.setUpTransport(this.wisp);
    }

    setUpTransport(previousUrl, recover = false) {
        this.connecting ??= (async () => {
            const alternative = recover && this.fallbackUrls.length
                ? await findAvailableWisp(this.fallbackUrls.filter(url => url !== previousUrl))
                : null;
            const url = alternative || previousUrl;
            const { default: EpoxyTransport } = await import('./vendor/epoxy-transport.mjs');
            const disconnect = new AbortController();
            const epoxy = new EpoxyTransport({ wisp: () => connectWisp(url, disconnect) });
            await epoxy.init();
            const transport = { epoxy, signal: disconnect.signal };
            this.transport = transport;
            this.wisp = url;

            if (alternative) {
                const events = new BroadcastChannel('proxy-wisp');
                events.postMessage({ previousUrl, url });
                events.close();
            }
            return transport;
        })().finally(() => { this.connecting = null; });
        return this.connecting;
    }

    async getTransport() {
        const transport = await (this.connecting || this.transport);
        if (transport.signal.aborted && this.transport === transport) {
            return this.setUpTransport(this.wisp, true);
        }
        return this.connecting || this.transport;
    }

    async request(remote, method, body, headers, signal) {
        const transport = await this.getTransport();
        const args = [remote, method, body, headers, signal];
        try {
            return await requestThrough(transport, args);
        } catch (err) {
            if (!transport.signal.aborted && !/\b(?:MuxTaskEnded|WsImplSocketClosed)\b|Wisp WebSocket failed to connect/.test(String(err))) {
                throw err;
            }

            // Share recovery across concurrent requests. Never replay a request with a body or side effects.
            const replacement = this.transport === transport
                ? await this.setUpTransport(this.wisp, true)
                : await (this.connecting || this.transport);
            if (body || (method !== 'GET' && method !== 'HEAD')) throw err;
            return requestThrough(replacement, args);
        }
    }

    async connect(...args) {
        const { epoxy } = await this.getTransport();
        return epoxy.connect(...args);
    }
}
