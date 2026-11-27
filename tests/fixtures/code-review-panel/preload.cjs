"use strict";

const { contextBridge, ipcRenderer } = require("electron");

function onChange(callback) {
  const receive = () => callback();
  ipcRenderer.on("code-review:changed", receive);
  return () => ipcRenderer.removeListener("code-review:changed", receive);
}

contextBridge.exposeInMainWorld("fixtureReview", {
  list: () => ipcRenderer.invoke("code-review:list"),
  create: (input) => ipcRenderer.invoke("code-review:create", input),
  details: (input) => ipcRenderer.invoke("code-review:details", input),
  start: (input) => ipcRenderer.invoke("code-review:start", input),
  cancel: (input) => ipcRenderer.invoke("code-review:cancel", input),
  attachComment: (input) => ipcRenderer.invoke("code-review:attach-comment", input),
  onChange,
  changeScenario: (input) => ipcRenderer.invoke("code-review-fixture:scenario", input),
});
