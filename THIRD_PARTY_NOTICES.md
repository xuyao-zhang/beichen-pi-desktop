# Third-Party Notices

This project depends on third-party open-source software. The lockfile is the authoritative dependency inventory.

Major components include:

- Pi Agent Harness / `@earendil-works/pi-coding-agent` — MIT — <https://github.com/earendil-works/pi>
- Electron — MIT; packaged releases also include Electron and Chromium license files — <https://github.com/electron/electron>
- Node.js runtime — MIT and bundled third-party notices — <https://nodejs.org/>
- React and React DOM — MIT — <https://github.com/facebook/react>
- Vite — MIT — <https://github.com/vitejs/vite>
- TypeScript — Apache-2.0 — <https://github.com/microsoft/TypeScript>
- Lucide — ISC — <https://github.com/lucide-icons/lucide>
- react-markdown and remark-gfm — MIT — <https://github.com/remarkjs/react-markdown>
- ripgrep 15.2.0 (`rg.exe`, shipped in `resources/search-tools`) — MIT OR Unlicense — <https://github.com/BurntSushi/ripgrep>
- fd 10.5.0 (`fd.exe`, shipped in `resources/search-tools`) — MIT OR Apache-2.0 — <https://github.com/sharkdp/fd>

The project distribution must retain license and notice files required by these components. Run `npm ci` from the committed lockfile to obtain complete metadata for the exact release.
