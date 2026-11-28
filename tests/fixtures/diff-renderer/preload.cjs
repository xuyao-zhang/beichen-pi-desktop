"use strict";

const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("beichen", {
  listWorkbenchChanges: () => ipcRenderer.invoke("diff-fixture:list"),
  readWorkbenchDiff: (input) => ipcRenderer.invoke("diff-fixture:read", input),
  pollWorkbenchDiff: (input) => ipcRenderer.invoke("diff-fixture:poll", input),
});
