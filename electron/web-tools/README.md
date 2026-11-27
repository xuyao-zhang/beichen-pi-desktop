# Web evidence

`createWebToolsService({ assertScope, readPolicy, readCredential? })` runs in Electron main. `assertScope` returns true for the authorized project, native Pi session and optional task binding. `readPolicy` returns the current `WebToolsPolicy` for that binding. Empty policy performs zero network requests.

- `fetch(scope, { url, maxCharacters? })` reads bounded HTML and text from an explicitly approved origin and path prefix. External sources use HTTPS. An explicit setting allows an exact loopback literal for local use.
- `search(scope, { query, limit?, language? })` queries the configured SearXNG JSON endpoint. The configured instance must support the JSON format. An optional `credentialId` refers to a host-held Authorization value. The service requests the value from `readCredential(scope, credentialId, exactOrigin)` and uses it for that endpoint only. [SearXNG Search API](https://docs.searxng.org/dev/search_api.html)
- `getCapabilities(scope)` reports configured features and approved origins before any network access. Fetch and search results contain typed failures and measured evidence.

Fetch reads up to three redirects inside its original origin and approved path prefix. Search accepts a direct provider response. DNS resolution checks the complete answer before the request pins its address. The scoped request revalidates authority before sending and before presenting the response. Fetch sends media preferences and a product identifier, and authenticated search sends its header only to the configured endpoint. [Node HTTP request configuration](https://nodejs.org/download/release/v24.19.0/docs/api/http.html), [IANA IPv4 registry](https://www.iana.org/assignments/iana-ipv4-special-registry), [IANA IPv6 registry](https://www.iana.org/assignments/iana-ipv6-special-registry)

HTML is parsed inertly by parse5. Results carry final source URLs, retrieval times, content type and text. Search URLs and excerpts are evidence without automatic page follow-up. URL credentials, common tracking query parameters and fragments stay out of citations. [parse5 7.3.0 license](https://github.com/inikulin/parse5/blob/v7.3.0/LICENSE)

## Desktop and native Pi bindings

Open **Web evidence** in the full Code inspector to save the SearXNG endpoint and approved fetch origins and paths. Saving changes updates the project policy. A connection diagnostic shows its target in a native confirmation before sending a bounded request. The window and native Pi generation must remain current through confirmation and response.

A host can supply a complete Authorization value in `BEICHEN_WEB_SEARXNG_AUTH_<ALIAS>`. Link the alias to the saved provider through the native confirmation, then select the secure reference. Electron seals the credential for that project and exact origin. Startup captures the dedicated aliases in the desktop process and reserves the whole Web environment namespace from generic tool grants and child exports. The renderer and Pi receive only reference or capability metadata.

The desktop binds `bindForeground({ cwd, resolveScope })` separately to each full Code Pi child. The private channel checks the actual session and its generation before authorizing a tool call. The permission broker admits the two typed Web tools according to the user's mode. The Windows bundle unpacks the native extension, private transport and its runtime files. `attach(scope, { workerSessionId? })` supports an independently bound native worker.

`node --test tests/web-tools.test.mjs` exercises actual loopback HTTP requests, cancellation, proof boundaries and the real offline Pi handlers. The fixture does not contact an external search provider or issue a model prompt.
