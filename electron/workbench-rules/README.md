# Workbench rules

`createRulesService({ stateDir })` resolves rules for the active checkout. Pass the authenticated window or session directory as `cwd`. If the application has selected a smaller project boundary, pass that trusted directory as `projectRoot`. Pass explicit file or directory selections as project-relative `targetPaths`. A linked Git worktree resolves against its own files.

Rules are applied from broad to specific. Enabled global copies precede repository rules, then deeper directories follow their ancestors. Within one directory, the order is `GEMINI.md`, the Claude sources, `AGENTS.md` or a valid `AGENTS.override.md`, then `GUARDRAILS.md`. Claude's layered sources are `.claude/CLAUDE.md`, `CLAUDE.md`, scoped `.claude/rules/**`, and `CLAUDE.local.md`. Conditional rules apply when an explicit target matches their `paths`. Text imports use a standalone `@relative-file.md` line in Gemini and Claude sources, with project boundaries, recursion limits and cycle detection.

Use the returned `context` for the model system prompt and use the same snapshot for the Rules panel. `sources` gives each rule's scope, order, SHA-256 and effective state. Conflicts report explicit AGENTS overrides and different text under matching Markdown headings in overlapping scopes. Keep `issues` visible when limits, unsafe paths or malformed rule files exclude content. `maxContextBytes` lets the calling route allocate 1–32 KiB to complete rule sources within its existing budget. The digest covers the exact rendered context.

`importGlobalRule` stores a confirmed rule copy in the app-owned SQLite store. When replacing different content for the same standard and label, pass the displayed `expectedSha`. `setGlobalRuleEnabled` changes whether the stored copy applies. Global discovery reads only this store. Project reads are bounded and refuse links, junctions, paths outside the project, and malformed UTF-8.

Source conventions follow the public [Codex AGENTS.md guide](https://learn.chatgpt.com/docs/agent-configuration/agents-md), [Claude Code memory guide](https://code.claude.com/docs/en/memory), and [Gemini CLI context guide](https://geminicli.com/docs/cli/gemini-md/).

## Native Pi and desktop binding

- Load `resources/pi-extensions/workbench-rules.ts` on the full Code route before the tool permission extension. Set `BEICHEN_WORKBENCH_RULES_STATE` to the app-owned rules directory and retain the normal `BEICHEN_WORKBENCH_WORKSPACE_STATE`, `BEICHEN_WORKBENCH_SESSION_DATABASE` and `BEICHEN_WORKBENCH_SANDBOX_HELPER` paths. Unpack `electron/workbench-rules/**` and the Pi bundle for the packaged Node process. Register the marker `beichen-workbench-rules` with the existing extension check.
- Register `registerRulesIpc({ ipcMain, recordForEvent, scopeForRecord, runMutation, getOptions })` through Electron’s normal `require`, which resolves the main-process imports through ASAR. The Pi extension and its bundled Node dependencies use the physical unpacked paths. `scopeForRecord` returns the actual native `{ cwd, sessionId, maxContextBytes? }` for the authenticated full Code window. `runMutation(record, operation)` keeps that scope stable through the operation. `getOptions()` returns `{ stateDir, workspaceStateDir, sessionDatabase, helperPath }`. Call the returned `cancelHooks({ cwd, sessionId })` with the current native scope before sending Stop to Pi, and call `dispose()` on shutdown.
- Bind `workbench:rules-{inspect,targets,global-import,global-enable,hooks,hook-save,hook-enable}` through the normal preload. `WorkbenchRulesPanel` expects the methods declared in `workbenchRulesTypes.ts` and a current-session `scopeKey`. `inspect` reports the current preview and the last prepared rule receipt. The receipt stores effective IDs, hashes and byte counts. A prepared request can still be cancelled before it reaches the provider.
- Pi's native system-prompt wrapper is matched against its structured `contextFiles`. Rules governed by this resolver appear once, while Pi's existing inherited sources remain. The extension allocates up to one quarter of the existing local estimate to these rules, capped at 32 KiB with a 1 KiB minimum. A 4,096-token target supplies 3,072 bytes for rules, measured as UTF-8.

## Lifecycle hooks

Create an app-owned draft, review the script and revision, then enable exactly that revision. Editing a script resets its approval. The project fingerprint includes the physical directory and Git metadata identity. The hook runs in the currently bound managed Windows Worktree using the existing AppContainer and Job Object. Plan mode and cancelled Stop events skip commands. A stopped preflight interrupts the native process and leaves a receipt. The runtime neither imports vendor hook scripts nor schedules additional Agent turns.

Use the `$BeichenHook` object in an approved PowerShell script. It provides only the event and permitted metadata. `UserPromptSubmit` and `PostToolUse` can opt into current text up to 12 KiB. Existing attachments, prior conversation, actual command arguments and provider credential fields stay out of the envelope. Scratch input and output are scoped to the broker run. The durable audit records identifiers, revision, elapsed times and result codes.

- `UserPromptSubmit` runs before the Agent loop and can return `@{ action = 'block' }` or `@{ action = 'replaceText'; text = 'new text' }`.
- `PreToolUse` can block by returning `@{ action = 'block' }` or exiting with code 2. It receives an optional workspace-relative path when the tool has one. Its decision runs before the existing tool permission checks.
- `PostToolUse` runs after actual tool execution. A text replacement preserves images, details and the original error state. Concurrent results on one Worktree share a serialized hook queue.
- `Stop` runs on a settled Pi run with `completed` or `error` outcome. Its result goes into the execution log.

The lifecycle names are documented in the public [Claude Code hooks reference](https://code.claude.com/docs/en/hooks).
