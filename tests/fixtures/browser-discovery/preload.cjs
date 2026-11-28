"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("fixtureDiscovery", {
  list: () => ipcRenderer.invoke("browser-discovery:list"),
});
