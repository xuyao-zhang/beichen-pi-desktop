# 北辰 Pi plugins

A plugin is a folder with a `beichen-plugin.json` manifest. It can add themes, slash commands, skills, prompt templates, keyboard shortcuts and settings. With the user's approval it can also add extensions and MCP servers, which run code.

插件是带有 `beichen-plugin.json` 清单的文件夹，可以增加主题、斜杠命令、技能、提示模板、快捷键和设置；经用户批准后还可以增加会运行代码的扩展和 MCP 服务器。下文是开发者参考，用英文书写；清单里面所有面向用户的文字都支持中英文（见 [Localized fields](#localized-fields)）。

The source of truth is `electron/plugins/manifest.cjs` (validation), `electron/plugins/registry.cjs` (state, trust, what Pi loads) and `src/plugins/` (the UI). Users manage plugins in **Customize › Plugins** and **Settings › Plugins and extensions**; see the [user guide](USER_GUIDE_EN.md#customize-and-plugins).

## Folder layout

```
hello-kit/                     the folder name must equal the manifest id
  beichen-plugin.json          the manifest: UTF-8 JSON, at most 64 KB
  icon.svg                     optional: .png or .svg, at most 128 KB
  commands/hello.md            command body: UTF-8 Markdown, at most 64 KB
  skills/<name>/SKILL.md       a skills folder
  prompts/                     a prompt-template folder
  ext/index.ts                 an extension entry (executable)
  mcp/server.mjs               an MCP server script (executable)
```

Rules, checked on every load, enable and install:

- Every path in the manifest is relative and, after `realpath`, must stay inside the plugin folder. Absolute paths, `..`, `\\?\` and UNC paths are rejected. Plugins must live on a local drive.
- The folder may contain **no links** of any kind: symbolic links, junctions and other reparse points are rejected, even when they point inside the folder.
- Windows device names (`CON`, `NUL`, `COM1`, ...), alternate data streams (`name:stream`), names ending in a dot or space, and names that differ only by case are rejected.
- Limits: 64 MB, 4000 entries and 16 levels for the whole folder; 4 MB per extension entry; 64 KB per command file.
- Validation never runs plugin code. It reports every problem with a JSON pointer such as `/contributes/themes/0/tokens/--wb-text`, and unknown keys are errors.

## Manifest reference

`schemaVersion` is `1`.

| Key | Required | Meaning |
| --- | --- | --- |
| `schemaVersion` | yes | Must be `1`. |
| `id` | yes | `^[a-z0-9][a-z0-9-]{1,63}$`. The `beichen-` prefix is reserved for built-in plugins. Unique across all scopes. |
| `version` | yes | Semantic version, such as `1.0.0`. |
| `name` | yes | 1-80 characters, [localizable](#localized-fields). |
| `description` | yes | 1-280 characters, localizable. |
| `author` | no | `{ "name": "...", "url": "https://..." }`; `url` must be https. |
| `homepage` | no | An https address. |
| `icon` | no | Relative path to a `.png` or `.svg`. |
| `hostVersion` | no | A semver range of 北辰 Pi versions, such as `>=1.9.0 <3.0.0`. A plugin outside it is reported as incompatible. |
| `capabilities` | when executable | Up to 32 entries; see [Trust and integrity](#trust-and-integrity). |
| `contributes` | no | What the plugin adds; see below. |

### Localized fields

`name`, `description`, a command's `title` and `description`, a setting's `title` and `description`, and a theme's `label` accept either a string or `{ "en": "...", "zh": "..." }`. Only `en` and `zh` are allowed, each must be non-empty, and at least one must be present. The interface shows the current language, then falls back to English, then Chinese, and a language switch applies at once. Write each language natively; never join two languages into one string. `src/plugins/localize.ts` resolves the snapshot.

### Contributions

All of `contributes` is optional. Entries are counted against these limits: themes 16, commands 64, skills and prompt-template folders 16 each, keybindings 64, settings 64, extensions 8, MCP servers 8.

| Key | Shape | What it does |
| --- | --- | --- |
| `commands` | `[{ id, title, description?, argumentHint?, file }]` | A slash command `/<pluginId>:<id>` and an entry in the command center. `file` is Markdown (`.md`). Choosing it only inserts the body into the composer, replacing `$ARGUMENTS` with the text typed after the command (appended at the end when the body has no `$ARGUMENTS`). It never sends on its own. |
| `keybindings` | `[{ command, key }]` | Binds a chord to one of **this plugin's** commands. |
| `themes` | `[{ id, label, mode, tokens }]` | A theme in the Appearance gallery, id `plugin:<pluginId>/<themeId>`. `mode` is `"light"` or `"dark"`. |
| `skills` | `string[]` of folders | Passed to Pi as `--skill <folder>`. |
| `promptTemplates` | `string[]` of folders | Passed to Pi as `--prompt-template <folder>`. |
| `mcpServers` | `[{ id, command, args?, env? }]` | An MCP server started as a local process. **Executable.** Needs the `mcp.stdio` capability. Registered as `<pluginId>.<serverId>` in Customize › MCP. `env` values may reference this plugin's settings as `${setting:<key>}` and nothing else. |
| `extensions` | `[{ id, entry, tools? }]` | A Pi extension (`.ts`, `.js`, `.mjs` or `.cjs`, at most 4 MB). **Executable.** `tools` lists the tool names it registers (`^[a-zA-Z][a-zA-Z0-9_]{0,63}$`, at most 16); the host adds them to Pi's tool allow-list. |
| `settings` | `[{ key, type, title, description?, default, enum?, sensitive? }]` | A form on the plugin's detail page. `type` is `string`, `number`, `boolean` or `enum` (`enum` lists 1-32 distinct strings). Stored as `<pluginId>.<key>`. A `sensitive` setting must be a `string` with an empty default; its value is encrypted with the system credential store and never sent to the interface. |

Ids inside a plugin (commands, themes, extensions, servers) match `^[a-z0-9][a-z0-9-]{0,47}$`; setting keys match `^[a-zA-Z][a-zA-Z0-9_-]{0,47}$`. Duplicates are errors.

**Keybindings.** A chord is written such as `ctrl+shift+u` and must include Ctrl or Alt unless it is a function key. Plain typing keys are never available.

- **Protected keys** can never be bound by a plugin: Esc, Enter, Ctrl+C, V, X, Z, A, Y, W, Q, R, K, Ctrl+Shift+M, Ctrl+Shift+Z, Ctrl+Shift+I, F5, F6, Shift+F6, F11, F12 and Alt+F4.
- **Avoid Ctrl+Alt.** On many keyboard layouts (Polish, German and others) Ctrl+Alt is AltGr, so the chord would also fire while typing characters. The validator warns; prefer Ctrl+Shift. Built-in plugins ship no Ctrl+Alt chords.
- A binding that collides with a built-in shortcut, the user's own shortcut (Settings › Keyboard) or an earlier plugin is ignored and listed in the plugin's detail page. The user always wins.

**Themes.** A theme sets only palette tokens (`--wb-canvas`, `--wb-sidebar`, `--wb-panel`, `--wb-raised`, `--wb-hover`, `--wb-selected`, `--wb-border`, `--wb-strong-border`, `--wb-text`, `--wb-muted`, `--wb-meta`, the accent family, `--wb-focus`, `--wb-link`, code, tooltip and syntax colors; the full list is `THEME_TOKENS` in `manifest.cjs`).

- Status colors (`--wb-good`, `--wb-wait`, `--wb-fail`, `--wb-info` and their relatives) belong to the host and are rejected.
- Values are `#hex`, `rgb()`, `hsl()` or `oklch()` literals of at most 64 characters. `var()`, `url()` and expressions are rejected. Colors must be opaque, except the selection, scrollbar and overlay tokens.
- Contrast is checked at load: body, muted and meta text on every surface at 4.5:1 or more, accent text on accent, code and syntax colors on the code background, and the strong border and focus ring at 3:1. Tokens you do not set are taken from the default palette of the same mode, and a failing token is named in the error.
- Themes from a project plugin never appear in the gallery, so opening a repository cannot change the app's look.

**Skills and prompt templates.** A folder of Markdown only is declarative. A folder that ships any other file (scripts, binaries) is treated as executable: it needs `capabilities`, the disclosure and the approval, is off in Restricted mode, and is refused in project plugins. A plugin `SKILL.md` may not declare `allowed-tools`: a plugin can never widen what the agent is allowed to do or change permission rules.

## Minimal examples

A declarative plugin: a command, its shortcut, a light theme and one setting. Everything below validates with the real validator; `tests/plugins-docs.test.mjs` extracts these blocks from this file and runs `validateManifest` on them, so they cannot drift.

<!-- example: hello-kit/beichen-plugin.json -->
```json
{
  "schemaVersion": 1,
  "id": "hello-kit",
  "version": "1.0.0",
  "name": { "en": "Hello kit", "zh": "问候工具包" },
  "description": {
    "en": "A greeting command with a shortcut, and a light theme.",
    "zh": "一个带快捷键的问候命令，和一个浅色主题。"
  },
  "hostVersion": ">=1.9.0 <3.0.0",
  "contributes": {
    "commands": [
      {
        "id": "hello",
        "title": { "en": "Say hello", "zh": "打个招呼" },
        "argumentHint": "[name]",
        "file": "commands/hello.md"
      }
    ],
    "keybindings": [{ "command": "hello", "key": "ctrl+shift+h" }],
    "themes": [
      {
        "id": "harbor",
        "label": { "en": "Harbor", "zh": "海港" },
        "mode": "light",
        "tokens": {
          "--wb-canvas": "#f4f7fb",
          "--wb-raised": "#ffffff",
          "--wb-text": "#1b2430",
          "--wb-muted": "#4a5565",
          "--wb-meta": "#566173",
          "--wb-accent": "#1a56a8",
          "--wb-accent-text": "#ffffff"
        }
      }
    ],
    "settings": [
      {
        "key": "tone",
        "type": "enum",
        "enum": ["friendly", "formal"],
        "default": "friendly",
        "title": { "en": "Tone", "zh": "语气" }
      }
    ]
  }
}
```

<!-- example: hello-kit/commands/hello.md -->
```markdown
Greet $ARGUMENTS in one friendly sentence, then ask what they would like to work on.
```

An executable plugin: one Pi extension that registers one tool. It declares what it needs, and the user is shown that before it runs.

<!-- example: ping-kit/beichen-plugin.json -->
```json
{
  "schemaVersion": 1,
  "id": "ping-kit",
  "version": "1.0.0",
  "name": { "en": "Ping kit", "zh": "连通测试" },
  "description": {
    "en": "One tool that answers pong.",
    "zh": "一个回答 pong 的工具。"
  },
  "capabilities": ["fs.read.workspace"],
  "contributes": {
    "extensions": [{ "id": "ping", "entry": "ext/index.ts", "tools": ["ping_kit_pong"] }]
  }
}
```

<!-- example: ping-kit/ext/index.ts -->
```ts
export default function (pi: any) {
  pi.registerTool({
    name: "ping_kit_pong", label: "Pong", description: "Answers pong.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() { return { content: [{ type: "text", text: "pong" }], details: {} }; },
  });
}
```

To try one: put the folder anywhere, then Customize › Plugins › **Install from folder...**. The detail page lists every problem with its JSON pointer; fix it and choose reload.

## Locations and scopes

| Scope | Location | Notes |
| --- | --- | --- |
| Built-in | `<resources>/plugins/<id>/` (read-only) | Declarative built-ins are on by default; executable ones are off. |
| User | `<userData>/plugins/<id>/` | "Install from folder..." copies here. Declarative plugins turn on after install; executable ones wait for approval. |
| Project | `<workspace>/.beichen/plugins/<id>/` | Appear only when the workspace is trusted, are off by default, and are marked as from this project. **Declarative content only**: extensions, MCP servers and skills with scripts never run. |

State is one file, `<userData>/plugins/state.json`, written atomically: `enabled`, `approvals`, `settings` and `restricted`. Tests always use a temporary `userData`.

The built-ins are `beichen-themes-classic` (two themes), `beichen-git-helpers` (review, commit message and test-explanation commands) and `beichen-writing` (a documentation-writing skill).

## Trust and integrity

- **Declarative** parts (themes, commands, Markdown-only skills and prompt templates, keybindings, settings) need no approval.
- **Executable** parts (extensions, MCP servers, skill or prompt folders with non-Markdown files) must declare `capabilities` and are disclosed before they are enabled. The disclosure lists each entry file or command line, the declared capabilities in plain sentences, and says that the code runs outside the sandbox with the user's account rights. The default button is Cancel.
- **Capabilities** are `fs.read.workspace`, `fs.write.workspace`, `fs.read.outside`, `exec.process`, `mcp.stdio`, `mcp.http`, `net.host:<host>` and `env.read:<NAME>`. They are the author's declaration, used for disclosure. Extensions and MCP processes are not sandboxed, so the host cannot force them to stay within it. MCP servers need `mcp.stdio`.
- **The tree hash.** An approval records the manifest's SHA-256, the capability list and a **tree hash**: SHA-256 over every file of the plugin folder (sorted relative paths with each file's content hash). Enabling an executable plugin must present the tree hash the disclosure showed (`filesSha256`), and it must equal the hash of the folder as it is on disk now. Otherwise the request is refused (`plugin_approval_incomplete` or `plugin_approval_mismatch`) and the plugin stays off.
- **Re-hash on load.** The hash is recomputed from file contents on every load, enable and Pi start. There is no cache keyed by path, size or timestamp, because those can be forged. Any change, including a sibling module an entry imports or a new file, returns the plugin to "needs approval" and its code stops running. Turning an executable plugin off also forgets its approval.
- Pi always starts with `--no-approve`, so a project's own `.pi` settings and extensions never run. Plugin content reaches Pi only through the arguments listed above.

## Restricted mode

Restricted mode (the switch at the top of Customize › Plugins and in Settings › Plugins and extensions) turns off every executable part of every plugin, approved or not. Declarative parts keep working. A blocked plugin shows a disabled switch and "Blocked by Restricted mode". It is stored as `restricted` in the plugin state and applies to every window.

## How Pi picks plugins up

- When a window's Pi process starts, the host adds `--skill` and `--prompt-template` for enabled plugins, and `--extension` entries (plus their tool names in the allow-list) for approved, unrestricted, non-project plugins. Only the Code route with workspace tools loads these.
- A change to what Pi loads (enabling a skill or extension, approval, Restricted mode, uninstall, a file change on reload) restarts that window's Pi **between turns**: at once when idle, after the running turn otherwise. The session continues. UI-only changes (themes, commands, shortcuts, settings) apply at once.
- Approved plugin MCP servers join the MCP list without restarting Pi. Each tool still needs its own grant on the MCP page.

## Install, update, uninstall

- **Install from folder / Gallery / Scaffolder**: browse built-in and catalog entries in the Plugin Gallery, generate a ready-to-validate plugin skeleton with the interactive Plugin Scaffolder (`electron/plugins/scaffold.cjs`), or use **Install from folder** which validates the folder, copies it to a staging folder, validates the copy again, then renames it to `<userData>/plugins/<id>`. Links, invalid manifests, the `beichen-` prefix and ids used by another scope are refused.
- The same id at a higher or equal version is an update: the old copy moves to `<userData>/plugin-backups/` first, and an executable plugin needs approval again because its hash changed. A lower version is a downgrade and needs explicit confirmation. A different plugin already in the folder is never overwritten.
- **Uninstall** (user plugins only) moves the folder to the backups, then deletes it after checking the path is inside the backup folder. The plugin's settings are kept only if the user chose to keep its data.

## Interface and tests

`window.beichen.plugins` (`electron/preload.cjs`): `list`, `describe(id)`, `setEnabled(id, enabled, approval?)`, `installFromFolder`, `uninstall(id)`, `setSetting(key, value)`, `setRestricted(bool)`, `reload`, `openFolder(id?)` and `onChanged(listener)`. Types are in `src/plugins/pluginTypes.ts`.

Tests: `node --test tests/plugins-*.test.mjs` for the manifest, registry, trust, themes, commands and i18n units, including `tests/plugins-docs.test.mjs` for the examples above; `node tools/run-desktop-tests.cjs plugins` after `npm run build` for the desktop test, which uses a temporary profile and the loopback model fixture.
