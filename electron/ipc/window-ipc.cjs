"use strict";

function registerWindowAndShellIpc({
  app,
  dialog,
  ipcMain,
  powerSaveBlocker,
  shell,
  fs,
  path,
  process,
  PI_AGENT_DIR,
  SECURITY_NOTICE_VERSION,
  OVERLAY_COLOR,
  windows,
  recordForEvent,
  logsDirectory,
  scratchFolder,
  readAppSettings,
  writeAppSettings,
}) {
  ipcMain.handle("dialog:pick-directory", async (event) => {
    const record = recordForEvent(event);
    const result = await dialog.showOpenDialog(record.window, {
      title: "选择 Codex 工作目录",
      defaultPath: record.config.cwd,
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle("app:open-logs", async () => {
    fs.mkdirSync(logsDirectory(), { recursive: true });
    return shell.openPath(logsDirectory());
  });

  ipcMain.handle("plugins:open-root", async () => {
    fs.mkdirSync(PI_AGENT_DIR, { recursive: true });
    return shell.openPath(PI_AGENT_DIR);
  });

  ipcMain.handle("shell:show-item", (_event, filePath) => {
    if (typeof filePath !== "string" || !path.isAbsolute(filePath) || /^\\\\/.test(filePath) || /^\/\//.test(filePath)) return false;
    shell.showItemInFolder(filePath);
    return true;
  });

  ipcMain.handle("app:mark-star", () => {
    writeAppSettings((current) => ({ ...current, starSeenVersion: app.getVersion() }));
    return true;
  });
  ipcMain.handle("first-run:scratch-folder", () => scratchFolder());
  ipcMain.handle("first-run:complete", () => {
    writeAppSettings((current) => ({ ...current, firstRunCompletedVersion: 1 }));
    return true;
  });
  ipcMain.handle("app:accept-security-notice", () => {
    writeAppSettings((current) => ({ ...current, securityNoticeAcceptedVersion: SECURITY_NOTICE_VERSION }));
    return true;
  });

  ipcMain.handle("app:ui-locale", (event, locale) => {
    const record = windows.get(event.sender.id);
    if (!record || (locale !== "zh" && locale !== "en")) return false;
    record.uiLocale = locale;
    return true;
  });
  ipcMain.handle("window:minimize", (event) => recordForEvent(event).window.minimize());

  // r4-settings: Settings › General › Keep the computer awake while a turn runs (one blocker per renderer).
  const sleepBlockers = new Map();
  ipcMain.handle("power:prevent-sleep", (event, active) => {
    const id = event.sender.id;
    const current = sleepBlockers.get(id);
    if (active === true && current === undefined) {
      sleepBlockers.set(id, powerSaveBlocker.start("prevent-app-suspension"));
      event.sender.once("destroyed", () => {
        const blocker = sleepBlockers.get(id);
        if (blocker !== undefined) powerSaveBlocker.stop(blocker);
        sleepBlockers.delete(id);
      });
    } else if (active !== true && current !== undefined) {
      powerSaveBlocker.stop(current);
      sleepBlockers.delete(id);
    }
    return sleepBlockers.has(id);
  });

  ipcMain.handle("window:toggle-maximize", (event) => {
    const win = recordForEvent(event).window;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return win.isMaximized();
  });
  ipcMain.handle("window:close", (event) => recordForEvent(event).window.close());

  let lastReportedChrome = "";
  ipcMain.handle("window:set-title-bar-overlay", (event, input) => {
    const win = recordForEvent(event).window;
    const color = typeof input?.color === "string" && OVERLAY_COLOR.test(input.color) ? input.color : undefined;
    const symbolColor = typeof input?.symbolColor === "string" && OVERLAY_COLOR.test(input.symbolColor) ? input.symbolColor : undefined;
    const height = Number.isInteger(input?.height) && input.height >= 32 && input.height <= 64 ? input.height : undefined;
    if (!color || !symbolColor || !height || win.isDestroyed()) return false;
    win.setBackgroundColor(color);
    const key = `${color}|${symbolColor}|${height}`;
    if (key !== lastReportedChrome) {
      lastReportedChrome = key;
      const saved = readAppSettings().windowChrome;
      if (saved?.color !== color || saved?.symbolColor !== symbolColor || saved?.height !== height) {
        try { writeAppSettings((current) => ({ ...current, windowChrome: { color, symbolColor, height } })); } catch { /* Best-effort chrome save. */ }
      }
    }
    if (process.platform !== "win32" || typeof win.setTitleBarOverlay !== "function") return false;
    win.setTitleBarOverlay({ color, symbolColor, height });
    return true;
  });
}

module.exports = { registerWindowAndShellIpc };
