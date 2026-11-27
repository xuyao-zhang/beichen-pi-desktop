"use strict";

const { contextBridge, ipcRenderer } = require("electron");

const call = (action) => (input) => ipcRenderer.invoke("git-publish:" + action, input);
const family = (name) => ({
  preview: call("preview-" + name),
  confirm: call("confirm-" + name),
  details: call(name + "-details"),
});

contextBridge.exposeInMainWorld("fixtureGit", {
  remotes: call("remotes"),
  history: call("history"),
  commit: family("commit"),
  push: family("push"),
  pullRequest: family("pr"),
  checks: family("checks"),
  message: { ...family("message"), cancel: call("cancel-message") },
  ci: {
    ...family("ci-repair"), history: call("ci-repair-history"), source: call("ci-source"), draft: call("create-ci-workflow"),
    workflow: call("ci-workflow"), approve: call("approve-ci-workflow"), start: call("start-ci-workflow"), cancel: call("cancel-ci-workflow"),
  },
  onChange(callback) {
    const receive = () => callback();
    ipcRenderer.on("git-publish:changed", receive);
    return () => ipcRenderer.off("git-publish:changed", receive);
  },
  secondSession: () => ipcRenderer.invoke("git-publish-fixture:switch"),
});
