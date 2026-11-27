# Browser verification

`createBrowserVerifier({ BaseWindow, WebContentsView, nativeImage, stateDirectory, confirmOrigin, assertScope })` runs in Electron main. The host supplies the app-owned state directory and the actual project, Pi session and optional task binding. The `assertScope` callback returns `true` for an authorized current or retained binding. The `confirmOrigin` callback obtains explicit approval for the named loopback origin and starting path before the browser opens.

- `begin({ scope, url, viewport? })` returns the verified run or `{ cancelled: true }`.
- `perform(runId, scope, action)` executes one bounded action. `finish(runId, scope)` publishes the measured result after the action returns. `cancel(runId, scope)` stops page work before publishing a cancelled record.
- `attachWorker(runId, scope, workerSessionId)` returns a private pipe environment for a different Pi session in that project. Pass these variables into that worker's environment and enable only the dedicated `browser_verify` tool from `resources/pi-extensions/browser-verification.ts`. The worker can act in the approved run. Origin approval, scope resolution, closure and artifact reads belong to the host.
- `readVerification(scope, recordingId)` returns the recorded timeline and results. `readScreenshot(scope, screenshotId)` verifies the PNG pixels against the scoped receipt and returns `{ screenshot, origin, png }` to the trusted host.
- `dispose()` retires active and initializing partitions and closes worker endpoints.

The verifier uses its own offscreen WebContentsView and ephemeral partition. It reuses the BrowserRun exact-origin request filtering, navigation protection, permissions and deny-all retirement. BrowserRun's optional `beforeNavigate` callback installs the verifier's fixed page policy before the first request. The isolated-world method accepts a world ID so the verifier's scoped target table stays separate from manual recording.

Page snapshots contain bounded visible observations and short-lived target IDs. Node and frame access stay in the browser. The worker receives action results, route paths and measured screenshot references. Credential-shaped input is rejected. Hidden or marked private text stays outside snapshot output, and visible protected forms or frames prevent screenshot capture. The recorder writes actual actions, timings, results and screenshot IDs into `stateDirectory/verifier/browser-verification`. It omits raw fill, selection and text-assertion parameters. A future replay caller can supply its own fixture parameters after a fresh approval.

Load the service through Electron's normal application import. Package `electron/browser-verifier/**` and the dedicated Pi extension as unpacked resources so the configured Node worker can load its pipe client. Connect the user-facing confirmation to `confirmOrigin` and use the authoritative project/session/task binding for later reads.

The implementation follows the public browser evidence workflow and Electron's view isolation APIs. [Antigravity browser recordings](https://antigravity.google/docs/ide/browser-recordings), [Electron WebContentsView](https://www.electronjs.org/docs/latest/api/web-contents-view).
