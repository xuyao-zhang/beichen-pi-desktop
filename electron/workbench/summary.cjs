"use strict";

const { pathsEqual } = require("../runtime-utils.cjs");

const SUMMARY_CONTENT = new Set(["message", "custom_message", "compaction", "branch_summary"]);

function summaryBoundary(timeline, targetId) {
  if (typeof targetId !== "string" || !targetId) throw new Error("请选择已有会话节点之后的检查点");
  const leafId = timeline?.leafId;
  if (typeof leafId !== "string" || !Array.isArray(timeline.entries)) throw new Error("Pi 会话尚无可摘要的后续内容");
  const entries = new Map(timeline.entries.map((entry) => [entry.id, entry]));
  if (entries.size !== timeline.entries.length) throw new Error("Pi 会话节点结构无效");
  const visited = new Set();
  let hasSuffix = false;
  let id = leafId;
  while (id !== null) {
    const entry = entries.get(id);
    if (!entry || visited.has(id)) throw new Error("Pi 会话路径不完整");
    if (id === targetId) {
      if (!hasSuffix) throw new Error("该检查点之后没有可摘要的对话内容");
      const beforeTarget = (entry.type === "message" && entry.message?.role === "user") || entry.type === "custom_message";
      return { targetId, leafId, summaryParentId: beforeTarget ? entry.parentId : entry.id };
    }
    hasSuffix ||= SUMMARY_CONTENT.has(entry.type);
    visited.add(id);
    id = entry.parentId;
  }
  throw new Error("该检查点不在当前 Pi 会话分支上");
}

function verifySummaryEntry(entry, boundary, receipt) {
  if (entry?.type !== "branch_summary" || entry.id !== receipt.summaryEntryId || entry.fromId !== receipt.fromId
    || entry.parentId !== boundary.summaryParentId || typeof entry.summary !== "string" || !entry.summary.trim() || entry.fromHook) {
    throw new Error("Pi 未保存匹配的原生分支摘要");
  }
}

async function runNativeBranchSummary({ candidate, boundary, model, thinkingLevel, agentDir, modelRuntime, signal }) {
  signal.throwIfAborted();
  const { createAgentSession, DefaultResourceLoader, SessionManager } = await import("@earendil-works/pi-coding-agent");
  const manager = SessionManager.open(candidate.path);
  if (manager.getSessionId() !== candidate.id || manager.getLeafId() !== boundary.leafId || !pathsEqual(manager.getCwd(), candidate.cwd)) {
    throw new Error("恢复分支已变更，无法生成摘要");
  }
  const resourceLoader = new DefaultResourceLoader({ cwd: candidate.cwd, agentDir, noExtensions: true, noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true });
  await resourceLoader.reload();
  signal.throwIfAborted();
  const { session } = await createAgentSession({ cwd: candidate.cwd, agentDir, sessionManager: manager,
    resourceLoader, model, thinkingLevel, modelRuntime, noTools: "all" });
  const abort = () => session.abortBranchSummary();
  try {
    if (!model?.id || !model?.provider || session.model?.id !== model.id || session.model?.provider !== model.provider
      || session.model?.api !== model.api || session.model?.baseUrl !== model.baseUrl) {
      throw new Error("原会话选择的模型无法生成摘要");
    }
    signal.throwIfAborted();
    signal.addEventListener("abort", abort, { once: true });
    const fromId = manager.getLeafId();
    const result = await session.navigateTree(boundary.targetId, { summarize: true });
    if (result.cancelled || signal.aborted) return { cancelled: true };
    const receipt = { cancelled: false, summaryEntryId: result.summaryEntry?.id, fromId };
    verifySummaryEntry(result.summaryEntry, boundary, receipt);
    return receipt;
  } finally {
    signal.removeEventListener("abort", abort);
    session.dispose();
  }
}

module.exports = { summaryBoundary, verifySummaryEntry, runNativeBranchSummary };
