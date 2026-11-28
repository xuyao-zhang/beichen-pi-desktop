# Local preview discovery

`createDevServerDiscovery({ listOwnedListeners, assertOwnedListener })` resolves candidates for the active native project session through `discover(scope, { scopeCurrent, signal })`. The optional IPC binder accepts a request with no renderer-supplied URL or filesystem scope and checks the window's native generation through result delivery.

Project declarations come from a bounded read of the current project's `package.json`. Direct Vite and Next development scripts with literal loopback and port flags yield declared candidates. A Next `PORT` assignment can supply the port. A declaration can describe a port before its server runs. [Vite CLI](https://vite.dev/guide/cli.html), [Next CLI](https://nextjs.org/docs/app/api-reference/cli/next).

The trusted terminal or worker adapter supplies live listener records with a project, session, origin, process ID and start time. A fresh ownership check precedes each bounded HTTP HEAD request and follows the response. The probe carries no credentials and follows no redirect. A manifest declaration alone causes no probe. [Node HTTP requests](https://nodejs.org/download/release/v24.19.0/docs/api/http.html).

The standalone picker returns the selected address for the preview field. The preview opens through the existing origin-approval flow. Console and Network observations come from that approved preview.

`node --test tests/browser-dev-discovery.test.mjs` checks literal declarations, physically separate child listeners, same-scope provenance and the IPC native generation fence. The Electron fixture verifies the on-demand picker and address transfer.
