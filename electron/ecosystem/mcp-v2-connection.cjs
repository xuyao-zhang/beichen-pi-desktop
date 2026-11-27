"use strict";

const { Client, StreamableHTTPClientTransport } = require("@modelcontextprotocol/client");

const MAX_CATALOG_PAGES = 8;

function createAdaptiveHttpConnection({ endpoint, headers, fetch, controller, connectTimeoutMs, callTimeoutMs, clientInfo,
  signal, onProtocol, onToolListChanged, onClosed, withAbort }) {
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch, requestInit: { headers }, reconnectionOptions: { maxRetries: 0 },
  });
  const client = new Client(clientInfo, {
    capabilities: {}, enforceStrictCapabilities: true, listMaxPages: MAX_CATALOG_PAGES,
    versionNegotiation: { mode: "auto", probe: { maxRetries: 0 } },
    inputRequired: { autoFulfill: false },
  });
  client.onclose = onClosed;
  client.onerror = () => {};
  client.setNotificationHandler("notifications/tools/list_changed", onToolListChanged);

  return {
    async connect() {
      await client.connect(transport, { signal, timeout: connectTimeoutMs });
      onProtocol(client.getNegotiatedProtocolVersion());
    },
    hasTools() {
      return Boolean(client.getServerCapabilities()?.tools);
    },
    revalidateTools() {
      return client.getProtocolEra() === "modern";
    },
    async list(cursor, requestSignal) {
      const params = cursor === undefined ? undefined : { cursor };
      return client.listTools(params, { signal: requestSignal, timeout: callTimeoutMs, cacheMode: "refresh" });
    },
    async call(name, args, requestSignal) {
      return client.callTool({ name, arguments: args }, { signal: requestSignal, timeout: callTimeoutMs });
    },
    async close({ grace = false } = {}) {
      if (grace && client.getProtocolEra() === "legacy" && transport.sessionId && !controller.signal.aborted) {
        try {
          await withAbort(transport.terminateSession(), AbortSignal.timeout(1000));
        } catch {
          // Closing also aborts the corresponding stream when the peer does not respond.
        }
      }
      controller.abort();
      await client.close();
    },
  };
}

module.exports = { createAdaptiveHttpConnection };
