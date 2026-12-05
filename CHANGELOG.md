# Changelog

## 2.0.0 — 2026-12-05 ("Polaris Next")

**北辰 Pi 2.0.0 ("Polaris Next")** is our largest milestone since `v1.8.2`, pairing a rebuilt, calmer desktop workbench with a complete Local-First & Hybrid Cloud AI engineering stack. Existing sessions carry over seamlessly, and earlier language and theme settings migrate automatically.

### Local Inference, GPU Compute HUD & 5-Way Air-Gapped Shield

- **5-Engine Local Inference Radar**: On-demand loopback discovery for **Ollama** (`:11434`), **LM Studio** (`:1234`), **llama.cpp** (`:8080`), **vLLM** (`:8000`), and **SGLang** (`:30000`), detecting real loaded `n_ctx` windows, reasoning capabilities, and VRAM state for one-click adoption.
- **Zero-Idle GPU Compute HUD (`Ctrl+Alt+G`)**: Read-only local `nvidia-smi` VRAM, utilization, and temperature HUD with zero polling when idle, plus live warnings for context-cliff saturation and low VRAM.
- **5-Way Fail-Closed Air-Gapped Privacy Shield**: One-click switching among **Air-Gapped (local-only)**, **Smart Hybrid**, and **Cloud** modes. Air-Gapped mode locks down five surfaces simultaneously: non-loopback model traffic & cloud fallback, web search/fetch tools, Windows sandbox networking, remote HTTP/SSE MCP servers, and cloud/relay API presets.

### KV-Cache Compiler, Context X-Ray & Local-LLM Reliability Shield

- **3-Zone Immutable KV-Cache Prefix Compiler**: Organizes context into Zone 0 (fixed system & tool schema), Zone 1 (stable cached history), and Zone 2 (trailing active turn) to maximize prefix cache hit rates across local and cloud engines.
- **Visual Context X-Ray (`Ctrl+Shift+X`) & Stage-1 Observation Masking**: Inspect per-zone token usage and exact KV-cache boundaries, and fold verbose older tool outputs with zero extra model calls while preserving exact recall (`beichen_recall_tool_result`).
- **Local-LLM Reliability Shield**: Inline `<think>` normalizer, 3-gram output loop breaker, 4-stage zero-LLM tool-argument repair, 5-pass Windows CRLF & fuzzy patch engine, and tamper-evident **Hash-Chained Execution Receipts**.

### Time-Travel Branch DAG, Dual-Model Arena & GenUI Sandbox Studio

- **Unified Branch DAG**: Visualize conversation forks and workspace file checkpoints in one time-travel branch tree with keyboard scrubbing and precise rewind (`Esc Esc` / `/rewind`).
- **Read-Only Multi-Model Arena (`Ctrl+Shift+A`)**: Stream two models concurrently on an isolated snapshot, comparing TTFT, tok/s, diff, and cost side by side with one-click winner promotion.
- **GenUI Sandbox Studio (`beichen-canvas://`)**: Isolated custom-protocol canvas for agent-authored interactive HTML, SVG, MCP views, charts, Mermaid diagrams, and MathML, alongside built-in browser verification replay.

### Agent Studio, Live Swarm DAG, Memory Graph & Self-Distilling Skills

- **Agent Studio & Live Swarm SVG DAG**: Create and manage custom user agents (roles, prompts, model pinning, and tool allow-lists), and monitor parallel worktree-isolated missions, workflows, and automations through a live interactive SVG dependency DAG.
- **Cross-Session Memory Graph**: Local `node:sqlite` FTS5 + offline **Hybrid RRF** memory store that extracts and injects reusable project conventions, pitfalls, and preferences across sessions without external services.
- **Self-Distilling Skills**: Deterministically distills successful sessions offline—pruning failed retries, extracting pitfalls, and parameterizing paths—into validated `SKILL.md` entries under **Customize › Skills**.

### Polaris Shell, Ambient Desktop & Productivity

- **Calmer Polaris Shell & Unified Control Kit**: Rebuilt window chrome with three views (**Code**, **Agents**, **Chat**), an eight-page searchable **Settings** center (`Ctrl+,`), four layout presets (**Focus**, **Standard**, **Pro**, and new **Knowledge work**), eight built-in themes (Obsidian, Paper, and six art themes) plus custom theme builder with enforced 4.5:1 contrast, and unified controls guarded by automated design-kit tests.
- **Raycast-Style 6-Prefix Command Center (`Ctrl+K`)**: Scoped search across All, Sessions, Commands, Files, and Settings, plus six instant action prefixes: `> arena`, `> xray`, `> airgap`, `> radar`, `> distill`, and `> branch`.
- **Ambient Desktop**: Global **Quick Chat** overlay (`Ctrl+Alt+Space`), **Open in external editor** handoff, **File conflict diff** dialog when files change on disk, and **Restore last session** option.
- **Smart Model Router, Direct `/plan`, Universal Attachments & Polyglot `@`**: Automatic routing across local and cloud models; `/plan` toggles Plan permission mode while `/plan <goal>` launches the reviewable workflow planner (with post-compaction plan re-injection); user-level and per-project permission rules; universal `+` attachments (images, PDFs, docs, code, archives, folders); and polyglot `@` symbol indexing.
- **Plugin Ecosystem, Gallery & Scaffolder**: Declarative and capability-gated executable plugins pinned by whole-folder SHA-256 tree hashes, Restricted mode kill-switch, built-in plugin gallery, and interactive plugin scaffolder. See [docs/PLUGINS.md](docs/PLUGINS.md).

### Security, Reliability & UI Craft Polish

- Hardened shortcut mapping so **Compute HUD** uses `Ctrl+Alt+G` without colliding with plugin command shortcuts, synchronized Obsidian/Paper root theme surfaces, restored dock close undo toasts, fixed forced-colors contrast, eliminated streaming transcript layout shift (CLS = 0), and unified Chinese/English terminology across all settings, dialogs, and tooltips.
- Reconciled repository ownership and package metadata under `xuyao-zhang/beichen-pi-desktop` (`Author: Xuyao Zhang / 北辰捡垃圾`).

## 1.9.0 — 2026-11-26

- Shortened the fixed agent instructions and added an independent local-context policy for recognized local and explicitly enabled self-hosted endpoints, with an optional request token target.
- Added deterministic budgeting for model-bound tool evidence and bounded recovery of exact Pi-persisted tool text on the active session branch. The budgeting step adds zero model calls.
- Added estimated request size and tool evidence usage to the context dashboard. Selected reasoning levels, performance modes, and Pi native compaction keep their independent controls.
- Documented the design and its research basis in [Local context design](docs/LOCAL_CONTEXT.md). Concrete Agent acceptance and model-specific quality, latency, and VRAM measurements are deferred.

## 1.8.2 — 2026-09-05

- Added one-click custom API presets under Settings → Custom API (bundled: Baimeow relay serving `kimi-k3-max` via OpenAI Chat Completions at `https://api.baimeow.icu/v1`). Selecting a preset pre-fills the endpoint and model, so only the API key — stored Windows-encrypted as before — needs to be entered; presets whose endpoint and model already exist hide automatically.
- Hardened the Pi backend lifecycle: unexpected exits recover cleanly, concurrent restarts are serialized, shutdown and window-close paths cannot spawn orphan processes, and synchronous spawn failures no longer leave stale restart state behind.
- Preserved stream correctness across restarts by discarding stale child output, reporting asynchronous stdin failures to the renderer, retaining thinking deltas and tool-call content indexes, and waiting for terminal child events before completing a forced stop.
- Tightened context-mode behavior and UI recovery for Quantum, Ghost, Ultra, and light routes, including bounded local reasoning compression, digest-leak prevention, accurate completed-turn handling, and safe session recovery after interrupted runs.
- Added regression coverage for backend restart/shutdown races, stream assembly, custom API normalization, context controls, session recovery, external-link policy, workspace handling, and related renderer utilities.
- Validation for this release: TypeScript typecheck passed, all 69 tests passed, and the production Vite build completed successfully.

## 1.8.1 — 2026-08-30

- Reframed the project as a local-first minimalist agent platform, moved post-turn context controls to the top of the project introduction, and added a fully bilingual README plus a complete English user guide.
- Added independent model, reasoning, and context-mode controls with complete token telemetry.
- Added Codex, Benchmark, Ultra Max, Quantum Collapse, and Ghost Payload behavior.
- Added custom API and local-model endpoints with Windows-encrypted credentials.
- Added seven visual themes and Chinese/English interface switching.
- Hardened navigation, authentication lifecycle, session continuity, IME input, attachments, and malformed messages.
- Added reasoning-context tests, real-time thinking UI, and digest-leak prevention.
- Upgraded to Electron 44.0.0 and Pi 0.84.4; `npm audit` reports zero known vulnerabilities.
- Prepared the first public source release with MIT licensing, privacy/security documentation, CSP, permission hardening, CI, Dependabot, and reproducible runtime provisioning.
