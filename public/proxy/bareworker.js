/*
 * bare-mux worker (v2.1.7 protocol)
 *
 * Supports both:
 *  - SharedWorker (desktop browsers / browsers with SharedWorker support)
 *  - DedicatedWorker + MessagePort bridge (mobile browsers without SharedWorker)
 */
"use strict";

const nativePostMessage = MessagePort.prototype.postMessage;

let currentTransport = null;
let currentTransportName = "";

const channel = new BroadcastChannel("bare-mux");
channel.postMessage({ type: "refreshPort" });

let browserSupportsTransferringStreamsCache = null;
function browserSupportsTransferringStreams() {
  if (browserSupportsTransferringStreamsCache === null) {
    const chan = new MessageChannel();
    const stream = new ReadableStream();
    try {
      nativePostMessage.call(chan.port1, stream, [stream]);
      browserSupportsTransferringStreamsCache = true;
    } catch (err) {
      browserSupportsTransferringStreamsCache = false;
    }
  }
  return browserSupportsTransferringStreamsCache;
}

function sendError(port, err, name) {
  console.error(`error while processing '${name}':`, err);
  nativePostMessage.call(port, { type: "error", error: err });
}

function noClients() {
  return new Error("there are no bare clients", {
    cause: "No BareTransport was set. Try creating a BareMuxConnection and calling setTransport() or setManualTransport() on it before using BareClient."
  });
}

async function handleFetch(message, port, transport) {
  const resp = await transport.request(
    new URL(message.fetch.remote),
    message.fetch.method,
    message.fetch.body,
    message.fetch.headers,
    null
  );

  if (!browserSupportsTransferringStreams() && resp.body instanceof ReadableStream) {
    const conversionResp = new Response(resp.body);
    resp.body = await conversionResp.arrayBuffer();
  }

  if (resp.body instanceof ReadableStream || resp.body instanceof ArrayBuffer) {
    nativePostMessage.call(port, { type: "fetch", fetch: resp }, [resp.body]);
  } else {
    nativePostMessage.call(port, { type: "fetch", fetch: resp });
  }
}

async function handleWebsocket(message, port, transport) {
  const onopen = (protocol) => {
    nativePostMessage.call(message.websocket.channel, { type: "open", args: [protocol] });
  };
  const onclose = (code, reason) => {
    nativePostMessage.call(message.websocket.channel, { type: "close", args: [code, reason] });
  };
  const onerror = (error) => {
    nativePostMessage.call(message.websocket.channel, { type: "error", args: [error] });
  };
  const onmessage = (data) => {
    if (data instanceof ArrayBuffer) {
      nativePostMessage.call(message.websocket.channel, { type: "message", args: [data] }, [data]);
    } else {
      nativePostMessage.call(message.websocket.channel, { type: "message", args: [data] });
    }
  };

  const [data, close] = await transport.connect(
    new URL(message.websocket.url),
    message.websocket.protocols,
    message.websocket.requestHeaders,
    onopen,
    onmessage,
    onclose,
    onerror
  );

  message.websocket.channel.onmessage = (event) => {
    if (event.data.type === "data") {
      data(event.data.data);
    } else if (event.data.type === "close") {
      close(event.data.closeCode, event.data.closeReason);
    }
  };

  nativePostMessage.call(port, { type: "websocket" });
}

function handleRemoteClient(message, port) {
  const remote = currentTransport;
  const transferables = [port];
  if (message.fetch?.body) transferables.push(message.fetch.body);
  if (message.websocket?.channel) transferables.push(message.websocket.channel);
  nativePostMessage.call(remote, { message, port }, transferables);
}

function handleConnection(connectionPort) {
  connectionPort.onmessage = async (event) => {
    const port = event.data.port;
    const message = event.data.message;

    if (message.type === "ping") {
      nativePostMessage.call(port, { type: "pong" });
    } else if (message.type === "set") {
      try {
        const AsyncFunction = (async function () { }).constructor;

        if (message.client.function === "bare-mux-remote") {
          currentTransport = message.client.args[0];
          currentTransportName = `bare-mux-remote (${message.client.args[1]})`;
        } else {
          try {
            const func = new AsyncFunction(message.client.function);
            const [newTransport, name] = await func();
            currentTransport = new newTransport(...message.client.args);
            currentTransportName = name;
          } catch (err) {
            err.cause = "The BareTransport provided was invalid. Common causes of this are a default export that is not a class that implements BareTransport if you are using `setTransport()`";
            throw err;
          }
        }
        console.log("set transport to ", currentTransport, currentTransportName);
        nativePostMessage.call(port, { type: "set" });
      } catch (err) {
        sendError(port, err, "set");
      }
    } else if (message.type === "get") {
      nativePostMessage.call(port, { type: "get", name: currentTransportName });
    } else if (message.type === "fetch") {
      try {
        if (!currentTransport) throw noClients();
        if (currentTransport instanceof MessagePort) {
          handleRemoteClient(message, port);
          return;
        }
        if (!currentTransport.ready) await currentTransport.init();
        await handleFetch(message, port, currentTransport);
      } catch (err) {
        sendError(port, err, "fetch");
      }
    } else if (message.type === "websocket") {
      try {
        if (!currentTransport) throw noClients();
        if (currentTransport instanceof MessagePort) {
          handleRemoteClient(message, port);
          return;
        }
        if (!currentTransport.ready) await currentTransport.init();
        await handleWebsocket(message, port, currentTransport);
      } catch (err) {
        sendError(port, err, "websocket");
      }
    }
  };
}

if (
  typeof SharedWorkerGlobalScope !== "undefined" &&
  self instanceof SharedWorkerGlobalScope
) {
  self.onconnect = (event) => {
    handleConnection(event.ports[0]);
  };
} else {
  // DedicatedWorker fallback: emulate a single persistent SharedWorker connection.
  const bridgePort = {
    onmessage: null,
    postMessage(data, transfer) {
      self.postMessage(data, transfer);
    },
  };
  handleConnection(bridgePort);
  self.onmessage = (event) => {
    if (typeof bridgePort.onmessage === "function") {
      bridgePort.onmessage({ data: event.data });
    }
  };
}

console.debug("bare-mux: running v2.1.7 (dedicated-worker fallback capable)");
