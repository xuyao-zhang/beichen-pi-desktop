"use strict";

function withWorkspaceReferences(message, targets) {
  if (typeof message !== "string" || !targets.length) throw new Error("index_reference_invalid");
  const references = targets.map((target) => {
    switch (target.kind) {
      case "session":
        return { kind: target.kind, title: target.label, sessionId: target.sessionId };
      case "branch":
        return { kind: target.kind, ref: target.ref, commit: target.commit };
      case "symbol":
        return { kind: target.kind, name: target.label, path: target.path, line: target.line, column: target.column };
      default:
        return { kind: target.kind, path: target.path };
    }
  });
  return message + "\n\nWorkspace references\n" + JSON.stringify(references);
}

module.exports = { withWorkspaceReferences };
