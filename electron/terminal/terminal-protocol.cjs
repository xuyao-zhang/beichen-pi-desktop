"use strict";

const { StringDecoder } = require("node:string_decoder");

const MARKER = "BEICHEN_TERMINAL ";
const MAX_PENDING = 16;
const MAX_CONTROL_LINE = 8_192;

function createTerminalProtocol() {
  const decoder = new StringDecoder("utf8");
  const starting = Promise.withResolvers();
  starting.promise.catch(() => undefined);
  const pending = new Map();
  let buffer = "";
  let sequence = 0;
  let ready = false;
  let closed = false;

  function receive(chunk) {
    if (closed) return;
    buffer += decoder.write(chunk);
    let next;
    while ((next = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, next).replace(/\r$/, "");
      buffer = buffer.slice(next + 1);
      if (!line.startsWith(MARKER) || line.length > MAX_CONTROL_LINE) continue;
      let message;
      try { message = JSON.parse(line.slice(MARKER.length)); } catch { continue; }
      if (!ready && message?.type === "ready" && message.appContainer === true && message.jobAssigned === true &&
        message.capabilityCount === 0 && Number.isSafeInteger(message.childPid) && message.childPid > 0) {
        ready = true;
        starting.resolve(message);
      } else if (ready && message?.type === "ack" && Number.isSafeInteger(message.id)) {
        const control = pending.get(message.id);
        if (!control) continue;
        pending.delete(message.id);
        clearTimeout(control.timer);
        if (message.success === true) control.resolve();
        else control.reject(new Error(typeof message.error === "string" ? message.error.slice(0, 500) : "Windows terminal control failed"));
      }
    }
    if (buffer.length > MAX_CONTROL_LINE) buffer = "";
  }

  function request(send, type, value) {
    if (!ready || closed) return Promise.reject(new Error("The native terminal has not opened or has exited"));
    if (pending.size >= MAX_PENDING || sequence >= 2_147_483_647) return Promise.reject(new Error("The terminal control queue is full"));
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("Windows terminal control timed out"));
      }, 6_000);
      timer.unref();
      pending.set(id, { resolve, reject, timer });
      Promise.resolve().then(() => send(type + " " + id + " " + value)).catch((error) => {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  function finish(error = new Error("The native terminal exited")) {
    if (closed) return;
    closed = true;
    starting.reject(error);
    for (const call of pending.values()) {
      clearTimeout(call.timer);
      call.reject(error);
    }
    pending.clear();
  }

  return { ready: starting.promise, receive, request, finish };
}

module.exports = { createTerminalProtocol };
