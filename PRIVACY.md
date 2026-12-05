# Privacy and Data Flow

北辰 Pi 2.0.0 ("Polaris Next") runs locally on Windows. Model requests are sent only to the local inference engine, cloud provider, or custom endpoint selected by the user — and in **Air-Gapped** mode, all non-loopback traffic is blocked fail-closed.

## 5-Way Fail-Closed Air-Gapped Privacy Shield

Users can switch between **Air-Gapped (local-only)**, **Smart Hybrid**, and **Cloud** privacy modes in **Settings › Models** or via the Command Center (`Ctrl+K` → `> airgap`). When **Air-Gapped** mode is active, five independent locks engage simultaneously (`electron/local-compute/privacy-gate.cjs`):

1. **Model routing lock**: Blocks every non-loopback model request and disables automatic cloud fallback (`airgap_cloud_model_blocked`). Only loopback addresses (`127.0.0.1`, `::1`, `localhost`) are permitted.
2. **Web tools lock**: Disables `web_search` and `web_fetch` completely.
3. **Command sandbox network lock**: Forces the Windows command sandbox network policy to `blocked`, regardless of per-session grants.
4. **MCP transport lock**: Blocks remote HTTP/SSE MCP servers while continuing to allow local `stdio` and strictly loopback HTTP/SSE MCP servers.
5. **Configuration & preset lock**: Hides cloud/relay API presets and rejects saving non-loopback custom API endpoints.

## On-Demand Loopback Inference Radar

The Local Inference Radar (`electron/local-compute/radar.cjs`) probes only the five local loopback ports (`127.0.0.1` for Ollama `:11434`, LM Studio `:1234`, llama.cpp `:8080`, vLLM `:8000`, and SGLang `:30000`). Non-loopback URLs are rejected unconditionally. Scans run on demand with strict connect/read timeouts and never contact external servers.

## Zero-Idle Local-Only GPU Telemetry

The Compute HUD (`Ctrl+Alt+G`, `electron/local-compute/gpu-telemetry.cjs`) reads GPU VRAM, utilization, and temperature strictly on the local machine via read-only `nvidia-smi` (`execFile`, `shell: false`). Polling is **zero-idle**: nothing is polled while the HUD is closed and no inference is running. Hardware metrics stay inside the local desktop process and are never uploaded or logged to any remote service.

## Transmitted Data (When Using Cloud or Non-Local Endpoints)

Depending on the task and mode, data sent to a selected remote provider or custom endpoint can include prompts, conversation history, provider-returned reasoning, universal attachments (images, PDFs, extracted text/code), selected project file contents, tool results, command output, cross-session memory excerpts you enable, and compacted context summaries.

## Local Context Budgeting, KV-Cache Compiler & Memory Graph

- Local context budgeting, the 3-Zone KV-Cache Prefix Compiler, and Stage-1 Observation Masking run deterministically in the local process with zero extra model calls. The Context X-Ray inspector (`Ctrl+Shift+X`) and token drawer read local counters over internal Electron IPC.
- Cross-Session Memory Graph (`node:sqlite` FTS5 + offline Hybrid RRF), Self-Distilling Skills, and Hash-Chained Execution Receipts store and compute everything locally under the user's profile.

## Zero Application Telemetry

北辰 Pi does not operate its own telemetry, analytics, crash-reporting, or update-tracking service. Provider-side logging, retention, training, billing, and privacy rules are controlled solely by the provider and account you choose.

## Credentials & Local Data Locations

Custom API keys and sensitive plugin settings are encrypted at rest with Windows `safeStorage` when available. Pi-managed OAuth and API credentials are stored under `%USERPROFILE%\.pi\agent\auth.json`. Encryption at rest does not protect against malware or another process running as the same Windows user.

Never attach credentials, private keys, personal documents, or proprietary source code unless the selected provider and endpoint are authorized to receive them (or switch to **Air-Gapped** mode with a local model).

Local data normally includes `%USERPROFILE%\.pi\agent\sessions`, `%USERPROFILE%\.pi\agent\auth.json`, `%APPDATA%\beichen-pi-desktop\beichen-settings.json`, and `%APPDATA%\beichen-pi-desktop\workbench\*.sqlite` (including memory graph, artifacts, and receipts). Uninstalling the application does not automatically erase Pi sessions or credentials.
