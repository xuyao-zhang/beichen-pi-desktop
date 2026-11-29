"use strict";

/**
 * The native text context menu every Windows app has: Cut/Copy/Paste/Select all in editable fields,
 * spelling suggestions, Copy on a selection, and Copy link / Open link on links. The renderer's own
 * menus (session rows, file paths, messages) call preventDefault on the DOM contextmenu event, which
 * stops this one from showing.
 */

const COPY = {
  zh: { undo: "撤销", redo: "重做", cut: "剪切", copy: "复制", paste: "粘贴", pasteText: "粘贴为纯文本", selectAll: "全选",
    copyLink: "复制链接", openLink: "打开链接", addWord: "添加到词典", noSuggestions: "没有拼写建议" },
  en: { undo: "Undo", redo: "Redo", cut: "Cut", copy: "Copy", paste: "Paste", pasteText: "Paste as plain text", selectAll: "Select all",
    copyLink: "Copy link", openLink: "Open link", addWord: "Add to dictionary", noSuggestions: "No spelling suggestions" },
};

/** Builds the menu template for one context-menu event. Pure, so it can be tested without Electron. */
function contextMenuTemplate(params, { locale = "en", openLink, copyText, replaceMisspelling, addWord } = {}) {
  const text = COPY[locale === "zh" ? "zh" : "en"];
  const flags = params.editFlags ?? {};
  const items = [];
  const separator = () => { if (items.length && items.at(-1).type !== "separator") items.push({ type: "separator" }); };

  if (params.isEditable && params.misspelledWord) {
    const suggestions = (params.dictionarySuggestions ?? []).slice(0, 5);
    for (const suggestion of suggestions) items.push({ label: suggestion, click: () => replaceMisspelling?.(suggestion) });
    if (!suggestions.length) items.push({ label: text.noSuggestions, enabled: false });
    items.push({ label: text.addWord, click: () => addWord?.(params.misspelledWord) });
    separator();
  }

  if (params.linkURL && /^https?:\/\//i.test(params.linkURL)) {
    items.push({ label: text.openLink, click: () => openLink?.(params.linkURL) });
    items.push({ label: text.copyLink, click: () => copyText?.(params.linkURL) });
    separator();
  }

  if (params.isEditable) {
    items.push({ label: text.undo, role: "undo", enabled: flags.canUndo !== false });
    items.push({ label: text.redo, role: "redo", enabled: flags.canRedo !== false });
    separator();
    items.push({ label: text.cut, role: "cut", enabled: flags.canCut !== false });
    items.push({ label: text.copy, role: "copy", enabled: flags.canCopy !== false });
    items.push({ label: text.paste, role: "paste", enabled: flags.canPaste !== false });
    items.push({ label: text.pasteText, role: "pasteAndMatchStyle", enabled: flags.canPaste !== false });
    separator();
    items.push({ label: text.selectAll, role: "selectAll", enabled: flags.canSelectAll !== false });
  } else if (params.selectionText && params.selectionText.trim()) {
    items.push({ label: text.copy, role: "copy" });
    items.push({ label: text.selectAll, role: "selectAll" });
  }

  while (items.length && items.at(-1).type === "separator") items.pop();
  return items;
}

/**
 * Wires the menu to a BrowserWindow. `localeFor()` returns the interface locale the renderer reported
 * (falls back to the system locale).
 */
function attachContextMenu(win, { Menu, clipboard, openLink, localeFor }) {
  const contents = win.webContents;
  contents.on("context-menu", (_event, params) => {
    const template = contextMenuTemplate(params, {
      locale: localeFor(),
      openLink,
      copyText: (value) => clipboard.writeText(value),
      replaceMisspelling: (word) => contents.replaceMisspelling(word),
      addWord: (word) => contents.session.addWordToSpellCheckerDictionary(word),
    });
    if (!template.length) return;
    Menu.buildFromTemplate(template).popup({ window: win });
  });
}

module.exports = { attachContextMenu, contextMenuTemplate };
