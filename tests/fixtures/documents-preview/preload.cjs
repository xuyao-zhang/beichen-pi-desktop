"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("documentFixture", {
  read: (request) => ipcRenderer.invoke("documents:read", request),
  previewAttachment: (request) => ipcRenderer.invoke("documents:attachment", request),
  readPdfSource: (request) => ipcRenderer.invoke("documents:pdf-source", request),
});
