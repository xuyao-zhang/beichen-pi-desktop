# Web evidence

`createWebToolsService({ assertScope, readPolicy, readCredential? })` runs in Electron main. `assertScope` returns true for the authorized project, native Pi session and optional task binding. `readPolicy` returns the current `WebToolsPolicy` for that binding. Empty policy performs zero network requests.

- `fetch(scope, { url, maxCharacters? })` reads bounded HTML and text from an explicitly approved origin and path prefix. External sources use HTTPS. An explicit setting allows an exact loopback literal for local use.
- `search(scope, { query, limit?, language? })` queries the configured SearXNG JSON endpoint. The configured instance must support the JSON format. An optional `credentialId` refers to a host-held Authorization value. The service requests the value from `readCredential(scope, credentialId, exactOrigin)` and uses it for that endpoint only. [SearXNG Search API](https://docs.searxng.org/dev/search_api.html)
- `getCapabilities(scope)` reports configured features and approved origins before any network access. Fetch and search results contain typed failures and measured evidence.

Fetch reads up to three redirects inside its original origin and approved path prefix. Search accepts a direct provider response. DNS resolution checks the complete answer before the request pins its address. The scoped request revalidates authority before sending and before presenting the response. Fetch sends media preferences and a product identifier, and authenticated search sends its header only to the configured endpoint. [Node HTTP request configuration](https://nodejs.org/download/release/v24.19.0/docs/api/http.html), [IANA IPv4 registry](https://www.iana.org/assignments/iana-ipv4-special-registry), [IANA IPv6 registry](https://www.iana.org/assignments/iana-ipv6-special-registry)

HTML is parsed inertly by parse5. Results carry final source URLs, retrieval times, content type and text. Search URLs and excerpts are evidence without automatic page follow-up. URL credentials, common tracking query parameters and fragments stay out of citations. [parse5 7.3.0 license](https://github.com/inikulin/parse5/blob/v7.3.0/LICENSE)

## Desktop and native Pi bindings

`registerWebToolsIpc({ ipcMain, recordForEvent, scopeForRecord, service })` binds `web-tools:{capabilities,search,fetch}` to authenticated full Code windows. `scopeForRecord` returns a binding derived from the actual current native Pi state. The returned disposer unregisters the handlers and cancels pending requests.

`createWebToolsNativeHost(service).attach(scope, { workerSessionId? })` returns private pipe variables for the verified native session. Pass these variables into the child and load `resources/pi-extensions/web-tools.ts`. Enable the applicable `web_search` and `web_fetch` tools for that worker. The private channel shares the tested framing from `electron/browser-verifier/transport.cjs` and uses Web-specific capability variables. Close the binding when its session or worker changes. Package the Web tools directory, the shared pipe transport and Pi extension as unpacked resources for native workers. Provider credentials stay in the host process.

`node --test tests/web-tools.test.mjs` exercises actual loopback HTTP requests, cancellation, proof boundaries and the real offline Pi handlers. The fixture does not contact an external search provider or issue a model prompt.
