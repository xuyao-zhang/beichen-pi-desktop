# Security Policy

## Supported version

Only the latest GitHub Release (`v2.0.0`) is supported with security fixes.

## Reporting a vulnerability

Do not publish credentials, private logs, session files, exploit details, or personal data in a public issue.

Use GitHub's [private vulnerability reporting form](https://github.com/xuyao-zhang/beichen-pi-desktop/security/advisories/new). Include the affected version, operating system, minimal reproduction, expected and actual behavior, and sanitized evidence.

If a secret was exposed, revoke or rotate it immediately. Deleting it from a later commit does not remove it from Git history.

## Security boundary

北辰 Pi is an autonomous local coding-agent client. Commands (the PowerShell the agent runs and the integrated terminal) run in a Windows sandbox: they can write only to this session's worktree and a temporary folder, and have no network access unless you allow it for the session. If the sandbox cannot start (not Windows, or a build without the sandbox helper), commands do not run.

In **Air-Gapped** privacy mode, a 5-way fail-closed gate blocks non-loopback model requests, disables web tools, locks command sandbox networking to blocked, blocks remote HTTP MCP servers, and prevents saving non-loopback custom API endpoints.

Interactive HTML/SVG/MCP canvases rendered by GenUI Studio load under the isolated `beichen-canvas://` custom scheme rather than the host renderer origin.

File edits you approve, extensions, MCP servers and plugin code run with your own Windows account rights. 北辰 Pi asks before it reads or changes a file outside the workspace; extensions, MCP servers and plugins are not limited this way. Bypass permissions stops asking before each action (protected files included), but your deny and ask rules (user-level and per-project), the workspace limits and the command sandbox still apply. It is never saved.

Do not open untrusted repositories, install untrusted Pi extensions or skills, or run the application against important files without version control and backups. See [PRIVACY.md](PRIVACY.md).
