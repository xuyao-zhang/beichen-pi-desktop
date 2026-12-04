import type { MissionRole, MissionTaskDraft } from "../missionTypes.ts";
import type { Locale } from "../types.ts";

export interface AgentMentionResolution {
  message: string;
  agentId?: string;
  systemPrompt?: string;
}

export interface AgentMentionContext {
  locale: Locale;
  cwd?: string;
  setToast?: (message: string | null) => void;
}

export interface ParsedAgentMention {
  agentId: string;
  prompt: string;
}

export interface ParsedSwarmCommand {
  goal: string;
  agentIds: string[];
}

const MENTION_RE = /^@agent:([a-z0-9][a-z0-9_-]{0,63})(?:\s+([\s\S]*))?$/i;
const SWARM_RE = /^\/swarm(?:\s+([\s\S]*))?$/i;
const INLINE_AGENT_RE = /@agent:([a-z0-9][a-z0-9_-]{0,63})/gi;

export function parseAgentMention(message: string): ParsedAgentMention | null {
  const match = MENTION_RE.exec(message.trim());
  if (!match) return null;
  return {
    agentId: match[1].toLowerCase(),
    prompt: (match[2] ?? "").trim(),
  };
}

export function parseSwarmCommand(message: string): ParsedSwarmCommand | null {
  const match = SWARM_RE.exec(message.trim());
  if (!match) return null;
  const rawBody = (match[1] ?? "").trim();
  const agentIds: string[] = [];
  const seen = new Set<string>();
  const cleaned = rawBody.replace(INLINE_AGENT_RE, (_full, id: string) => {
    const clean = id.toLowerCase();
    if (!seen.has(clean)) {
      seen.add(clean);
      agentIds.push(clean);
    }
    return "";
  }).replace(/\s{2,}/g, " ").trim();
  return { goal: cleaned, agentIds };
}

export function buildAgentPromptEnvelope(profile: AgentProfile, userPrompt: string, locale: Locale): string {
  const displayName = locale === "zh" && profile.nameZh ? profile.nameZh : profile.name;
  const ceiling = profile.permissionCeiling ?? "manual";
  const memoryScope = profile.memoryScope ?? "project";
  const tools = Array.isArray(profile.allowedTools) && profile.allowedTools.length > 0
    ? profile.allowedTools.join(", ")
    : "session-default";

  const lines = [
    `<agent_persona id="${profile.id}" name="${displayName}" scope="${profile.scope}" permission_ceiling="${ceiling}" memory_scope="${memoryScope}" allowed_tools="${tools}">`,
    profile.systemPrompt.trim(),
    "Respect the declared permission_ceiling and allowed_tools; never attempt to exceed the active session security policy.",
    "</agent_persona>",
  ];
  if (userPrompt.trim()) {
    lines.push("", userPrompt.trim());
  }
  return lines.join("\n");
}

function roleForProfile(profile: AgentProfile): MissionRole {
  const ceiling = profile.permissionCeiling ?? "manual";
  if (ceiling === "plan") return "planner";
  const tools = profile.allowedTools;
  const canWrite = !Array.isArray(tools) || tools.includes("apply_patch");
  if ((ceiling === "accept-edits" || ceiling === "auto") && canWrite) return "executor";
  return "reviewer";
}

/**
 * Generates a ready-to-launch multi-agent Mission DAG from a `/swarm <goal>`
 * prompt and selected/available Agent Studio personas.
 */
export function buildSwarmDraftFromGoal(
  goal: string,
  profiles: readonly AgentProfile[],
  locale: Locale,
  selectedIds: readonly string[] = [],
): { title: string; tasks: MissionTaskDraft[] } {
  const cleanGoal = goal.trim();
  const byId = new Map(profiles.map((item) => [item.id, item]));
  const chosen: AgentProfile[] = [];
  for (const id of selectedIds) {
    const found = byId.get(id.toLowerCase());
    if (found && !chosen.some((item) => item.id === found.id)) {
      chosen.push(found);
    }
  }
  if (chosen.length === 0) {
    for (const fallbackId of ["architect", "qa-reviewer", "security-auditor"]) {
      const found = byId.get(fallbackId);
      if (found) chosen.push(found);
    }
  }

  const title = (cleanGoal || (locale === "zh" ? "多智能体协同任务" : "Multi-agent swarm")).slice(0, 110);
  if (chosen.length === 0) {
    return {
      title,
      tasks: [
        {
          key: "plan",
          title: locale === "zh" ? "架构规划" : "Architecture plan",
          role: "planner",
          text: cleanGoal || (locale === "zh" ? "分析需求并制定实施方案。" : "Analyze requirements and draft an implementation plan."),
          dependsOn: [],
          workspaceKey: "main",
        },
        {
          key: "execute",
          title: locale === "zh" ? "实施变更" : "Implement changes",
          role: "executor",
          text: cleanGoal || (locale === "zh" ? "按计划完成代码改动并验证。" : "Implement the plan and verify changes."),
          dependsOn: ["plan"],
          workspaceKey: "main",
        },
      ],
    };
  }

  const tasks: MissionTaskDraft[] = chosen.map((profile, idx) => {
    const displayName = locale === "zh" && profile.nameZh ? profile.nameZh : profile.name;
    const role = roleForProfile(profile);
    const key = `step-${idx + 1}-${profile.id.replace(/[^a-z0-9_-]/gi, "").slice(0, 24)}`;
    const prevKey = idx > 0 ? `step-${idx}-${chosen[idx - 1].id.replace(/[^a-z0-9_-]/gi, "").slice(0, 24)}` : null;
    const taskPrompt = locale === "zh"
      ? `作为「${displayName}」参与协同任务：${cleanGoal || "完成当前目标"}`
      : `Act as "${displayName}" for this swarm goal: ${cleanGoal || "complete the current objective"}`;
    return {
      key,
      title: displayName.slice(0, 120),
      role,
      agentId: profile.id,
      agentName: displayName,
      text: taskPrompt,
      dependsOn: prevKey ? [prevKey] : [],
      workspaceKey: role === "executor" ? `wt-${profile.id.slice(0, 20)}` : "main",
      ...(profile.model?.provider && profile.model?.modelId
        ? {
          model: {
            provider: profile.model.provider,
            modelId: profile.model.modelId,
            thinkingLevel: profile.model.thinkingLevel ?? "off",
          },
        }
        : {}),
    };
  });

  return { title, tasks };
}

/**
 * Resolves `@agent:<id>` prompt prefixes into the active user prompt envelope.
 * Called from the frozen App.tsx submit path.
 */
export async function resolveAgentPromptPrefix(
  message: string,
  ctx?: AgentMentionContext,
): Promise<AgentMentionResolution> {
  const parsed = parseAgentMention(message);
  if (!parsed) {
    return { message };
  }
  const locale: Locale = ctx?.locale ?? "en";
  const api = typeof window !== "undefined" ? window.beichen?.agentStudio : undefined;
  if (!api) {
    return { message };
  }
  let profile: AgentProfile | null = null;
  try {
    profile = await api.get(parsed.agentId);
    if (!profile) {
      const list = await api.list();
      profile = list.find((item) => item.id.toLowerCase() === parsed.agentId) ?? null;
    }
  } catch {
    profile = null;
  }

  if (!profile) {
    ctx?.setToast?.(
      locale === "zh"
        ? `未找到智能体 @agent:${parsed.agentId}，已按普通消息发送。`
        : `Agent @agent:${parsed.agentId} was not found; sending as a normal prompt.`,
    );
    return { message };
  }

  const displayName = locale === "zh" && profile.nameZh ? profile.nameZh : profile.name;
  ctx?.setToast?.(
    locale === "zh"
      ? `已使用智能体「${displayName}」(@agent:${profile.id})`
      : `Using agent "${displayName}" (@agent:${profile.id})`,
  );

  const enveloped = buildAgentPromptEnvelope(profile, parsed.prompt, locale);
  return {
    message: enveloped,
    agentId: profile.id,
    systemPrompt: profile.systemPrompt,
  };
}
