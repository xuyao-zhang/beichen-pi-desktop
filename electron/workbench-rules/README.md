# Workbench rules

`createRulesService({ stateDir })` resolves rules for the active checkout. Pass the authenticated window or session directory as `cwd`. If the application has selected a smaller project boundary, pass that trusted directory as `projectRoot`. Pass explicit file or directory selections as project-relative `targetPaths`. A linked Git worktree resolves against its own files.

Rules are applied from broad to specific. Enabled global copies precede repository rules, then deeper directories follow their ancestors. Within one directory, the order is `GEMINI.md`, the Claude sources, `AGENTS.md` or a valid `AGENTS.override.md`, then `GUARDRAILS.md`. Claude's layered sources are `.claude/CLAUDE.md`, `CLAUDE.md`, scoped `.claude/rules/**`, and `CLAUDE.local.md`. Conditional rules apply when an explicit target matches their `paths`. Text imports use a standalone `@relative-file.md` line in Gemini and Claude sources, with project boundaries, recursion limits and cycle detection.

Use the returned `context` for the model system prompt and use the same snapshot for the Rules panel. `sources` gives each rule's scope, order, SHA-256 and effective state. Conflicts report explicit AGENTS overrides and different text under matching Markdown headings in overlapping scopes. Keep `issues` visible when limits, unsafe paths or malformed rule files exclude content. `maxContextBytes` lets the calling route allocate 1–32 KiB to complete rule sources within its existing budget. The digest covers the exact rendered context.

`importGlobalRule` stores a confirmed rule copy in the app-owned SQLite store. When replacing different content for the same standard and label, pass the displayed `expectedSha`. `setGlobalRuleEnabled` changes whether the stored copy applies. Global discovery reads only this store. Project reads are bounded and refuse links, junctions, paths outside the project, and malformed UTF-8.

Source conventions follow the public [Codex AGENTS.md guide](https://learn.chatgpt.com/docs/agent-configuration/agents-md), [Claude Code memory guide](https://code.claude.com/docs/en/memory), and [Gemini CLI context guide](https://geminicli.com/docs/cli/gemini-md/).
