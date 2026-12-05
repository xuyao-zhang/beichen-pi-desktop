import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from "react";
import {
  Bot,
  CheckCircle2,
  Code2,
  Compass,
  Copy,
  Cpu,
  Download,
  Layers,
  Plus,
  Search,
  Shield,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
} from "lucide-react";
import type { Locale, ModelInfo } from "../types.ts";
import { EmptyState } from "../design/EmptyState.tsx";
import { PaneSelect } from "../design/MenuSelect.tsx";
import { agentStudioCopyOf } from "./agentStudioCopy.ts";
import "./agentStudio.css";

export interface AgentStudioPanelProps {
  locale: Locale;
  cwd?: string;
}

type ScopeFilter = "all" | "builtin" | "user" | "project";
type PermissionValue = "plan" | "manual" | "accept-edits" | "auto";
type MemoryScopeValue = "none" | "project" | "global" | "all";

const ALL_TOOLS = [
  "read",
  "grep",
  "find",
  "ls",
  "apply_patch",
  "beichen_powershell",
  "web_search",
  "fetch",
  "publish_artifact",
  "read_artifact",
  "request_decision",
  "finish_task",
] as const;

const READ_ONLY_TOOLS = ["read", "grep", "find", "ls", "publish_artifact", "read_artifact", "request_decision", "finish_task"];
const CODE_EDITOR_TOOLS = ["read", "grep", "find", "ls", "apply_patch", "publish_artifact", "read_artifact", "request_decision", "finish_task"];
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const ICON_OPTIONS = ["compass", "shield", "search", "check-circle", "bot", "code", "sparkles", "terminal", "cpu", "layers"] as const;
const PERMISSION_OPTIONS: PermissionValue[] = ["plan", "manual", "accept-edits", "auto"];
const MEMORY_OPTIONS: MemoryScopeValue[] = ["none", "project", "global", "all"];

interface AgentDraft {
  isNew: boolean;
  id: string;
  scope: "user" | "project";
  name: string;
  nameZh: string;
  description: string;
  descriptionZh: string;
  systemPrompt: string;
  icon: string;
  color: string;
  modelKey: string;
  thinkingLevel: string;
  allowedTools: string[];
  permissionCeiling: PermissionValue;
  memoryScope: MemoryScopeValue;
  tagsText: string;
}

function modelKeyOf(provider: string, modelId: string) {
  return `${provider}::${modelId}`;
}

function parseModelKey(key: string): { provider: string; modelId: string } | null {
  if (!key) return null;
  const idx = key.indexOf("::");
  if (idx <= 0) return null;
  return { provider: key.slice(0, idx), modelId: key.slice(idx + 2) };
}

function AgentIcon({ icon, size = 15 }: { icon?: string; size?: number }) {
  switch (icon) {
    case "compass": return <Compass size={size} strokeWidth={1.75} aria-hidden="true" />;
    case "shield": return <Shield size={size} strokeWidth={1.75} aria-hidden="true" />;
    case "search": return <Search size={size} strokeWidth={1.75} aria-hidden="true" />;
    case "check-circle": return <CheckCircle2 size={size} strokeWidth={1.75} aria-hidden="true" />;
    case "code": return <Code2 size={size} strokeWidth={1.75} aria-hidden="true" />;
    case "sparkles": return <Sparkles size={size} strokeWidth={1.75} aria-hidden="true" />;
    case "terminal": return <Terminal size={size} strokeWidth={1.75} aria-hidden="true" />;
    case "cpu": return <Cpu size={size} strokeWidth={1.75} aria-hidden="true" />;
    case "layers": return <Layers size={size} strokeWidth={1.75} aria-hidden="true" />;
    default: return <Bot size={size} strokeWidth={1.75} aria-hidden="true" />;
  }
}

function draftFromProfile(profile: AgentProfile): AgentDraft {
  return {
    isNew: false,
    id: profile.id,
    scope: profile.scope === "project" ? "project" : "user",
    name: profile.name,
    nameZh: profile.nameZh ?? "",
    description: profile.description ?? "",
    descriptionZh: profile.descriptionZh ?? "",
    systemPrompt: profile.systemPrompt,
    icon: profile.icon ?? "bot",
    color: profile.color ?? "accent",
    modelKey: profile.model?.provider && profile.model?.modelId
      ? modelKeyOf(profile.model.provider, profile.model.modelId)
      : "",
    thinkingLevel: profile.model?.thinkingLevel ?? "off",
    allowedTools: Array.isArray(profile.allowedTools) ? [...profile.allowedTools] : [...READ_ONLY_TOOLS],
    permissionCeiling: profile.permissionCeiling ?? "manual",
    memoryScope: profile.memoryScope ?? "project",
    tagsText: (profile.tags ?? []).join(", "),
  };
}

function emptyDraft(): AgentDraft {
  return {
    isNew: true,
    id: "",
    scope: "user",
    name: "",
    nameZh: "",
    description: "",
    descriptionZh: "",
    systemPrompt: "",
    icon: "bot",
    color: "accent",
    modelKey: "",
    thinkingLevel: "off",
    allowedTools: [...READ_ONLY_TOOLS],
    permissionCeiling: "plan",
    memoryScope: "project",
    tagsText: "",
  };
}

function errorText(error: unknown, fallback: string) {
  if (error instanceof Error && error.message) {
    return error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
  }
  return fallback;
}

export default function AgentStudioPanel({ locale, cwd }: AgentStudioPanelProps) {
  const copy = agentStudioCopyOf(locale);
  const baseId = useId().replace(/:/g, "");
  const api = typeof window !== "undefined" ? window.beichen?.agentStudio : undefined;

  const [profiles, setProfiles] = useState<AgentProfile[]>([]);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string>("");
  const [draft, setDraft] = useState<AgentDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadProfiles = useCallback(async () => {
    if (!api) {
      setLoading(false);
      return;
    }
    try {
      const list = await api.list();
      const safe = Array.isArray(list) ? list : [];
      setProfiles(safe);
      setSelectedId((prev) => (prev && safe.some((item) => item.id === prev) ? prev : safe[0]?.id ?? ""));
      setError("");
    } catch (failure) {
      setError(errorText(failure, copy.errorLoad));
    } finally {
      setLoading(false);
    }
  }, [api, copy.errorLoad]);

  useEffect(() => {
    void loadProfiles();
    if (!api?.onChanged) return;
    return api.onChanged(() => {
      void loadProfiles();
    });
  }, [api, cwd, loadProfiles]);

  useEffect(() => {
    const beichen = typeof window !== "undefined" ? window.beichen : undefined;
    if (!beichen?.listProviders || !beichen?.listModels) return;
    let active = true;
    void (async () => {
      try {
        const providers = await beichen.listProviders();
        const batches = await Promise.all(
          providers.filter((item) => item.ready).slice(0, 8).map((provider) =>
            beichen.listModels(provider.id).catch(() => [] as ModelInfo[]),
          ),
        );
        if (active) setModels(batches.flat());
      } catch {
        // Model picker degrades cleanly to inherit-only when no providers are configured.
      }
    })();
    return () => { active = false; };
  }, []);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return profiles.filter((item) => {
      if (scopeFilter !== "all" && item.scope !== scopeFilter) return false;
      if (!needle) return true;
      const haystack = [
        item.id,
        item.name,
        item.nameZh ?? "",
        item.description,
        item.descriptionZh ?? "",
        ...(item.tags ?? []),
      ].join(" ").toLowerCase();
      return haystack.includes(needle);
    });
  }, [profiles, scopeFilter, query]);

  const selected = useMemo(
    () => profiles.find((item) => item.id === selectedId) ?? null,
    [profiles, selectedId],
  );

  useEffect(() => {
    setConfirmDelete(false);
    if (!selected) {
      setDraft((current) => (current?.isNew ? current : null));
      return;
    }
    if (selected.scope !== "builtin") {
      setDraft((current) => (current?.isNew ? current : draftFromProfile(selected)));
    } else {
      setDraft((current) => (current?.isNew ? current : null));
    }
  }, [selected]);

  if (!api) {
    return <EmptyState icon={<Bot size={16} strokeWidth={1.75} />} title={copy.unavailable} />;
  }

  const displayName = (profile: AgentProfile) => (locale === "zh" && profile.nameZh ? profile.nameZh : profile.name);
  const displayDesc = (profile: AgentProfile) => (locale === "zh" && profile.descriptionZh ? profile.descriptionZh : profile.description);
  const scopeLabel = (scope: AgentProfile["scope"]) =>
    scope === "builtin" ? copy.badgeBuiltin : scope === "project" ? copy.badgeProject : copy.badgeUser;

  const flashNotice = (msg: string) => {
    setError("");
    setNotice(msg);
  };

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    if (!api || !draft || saving) return;
    if (!draft.name.trim() || !draft.systemPrompt.trim()) {
      setError(copy.errorRequired);
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const parsedModel = parseModelKey(draft.modelKey);
      const tags = draft.tagsText
        .split(/[,，\n]/g)
        .map((tag) => tag.trim())
        .filter(Boolean);
      const payload: AgentProfileInput = {
        ...(draft.id.trim() ? { id: draft.id.trim().toLowerCase() } : {}),
        scope: draft.scope,
        name: draft.name.trim(),
        ...(draft.nameZh.trim() ? { nameZh: draft.nameZh.trim() } : {}),
        description: draft.description.trim(),
        ...(draft.descriptionZh.trim() ? { descriptionZh: draft.descriptionZh.trim() } : {}),
        systemPrompt: draft.systemPrompt.trim(),
        icon: draft.icon,
        color: draft.color,
        model: parsedModel
          ? { provider: parsedModel.provider, modelId: parsedModel.modelId, thinkingLevel: draft.thinkingLevel || "off" }
          : null,
        allowedTools: draft.allowedTools,
        permissionCeiling: draft.permissionCeiling,
        memoryScope: draft.memoryScope,
        tags,
      };
      const saved = await api.save(payload);
      await loadProfiles();
      setSelectedId(saved.id);
      setDraft(draftFromProfile(saved));
      flashNotice(copy.savedNotice);
    } catch (failure) {
      setError(errorText(failure, copy.errorSave));
    } finally {
      setSaving(false);
    }
  }

  async function handleDuplicate(id: string) {
    if (!api) return;
    setError("");
    setNotice("");
    try {
      const duplicated = await api.duplicate(id);
      await loadProfiles();
      setSelectedId(duplicated.id);
      setDraft(draftFromProfile(duplicated));
      flashNotice(copy.duplicatedNotice);
    } catch (failure) {
      setError(errorText(failure, copy.errorSave));
    }
  }

  async function handleDelete(id: string) {
    if (!api) return;
    setError("");
    setNotice("");
    try {
      await api.remove(id);
      setConfirmDelete(false);
      setDraft(null);
      await loadProfiles();
      flashNotice(copy.deletedNotice);
    } catch (failure) {
      setError(errorText(failure, copy.errorSave));
    }
  }

  async function handleExport(id: string) {
    if (!api) return;
    setError("");
    setNotice("");
    try {
      const result = await api.exportProfile(id);
      if (result.ok) {
        flashNotice(copy.exportedNotice);
      }
    } catch (failure) {
      setError(errorText(failure, copy.errorExport));
    }
  }

  async function handleImport() {
    if (!api) return;
    setError("");
    setNotice("");
    try {
      const result = await api.importProfile();
      if (result.ok && result.profile) {
        await loadProfiles();
        setSelectedId(result.profile.id);
        setDraft(draftFromProfile(result.profile));
        flashNotice(copy.importedNotice.replace("{name}", displayName(result.profile)));
      } else if (result.error) {
        setError(result.error);
      }
    } catch (failure) {
      setError(errorText(failure, copy.errorImport));
    }
  }

  function handleCopyMention(id: string) {
    const mention = `@agent:${id} `;
    void navigator.clipboard?.writeText(mention).catch(() => undefined);
    flashNotice(copy.copiedMention.replace("{mention}", mention.trim()));
  }

  function toggleTool(tool: string, checked: boolean) {
    setDraft((current) => {
      if (!current) return current;
      const next = checked
        ? [...new Set([...current.allowedTools, tool])]
        : current.allowedTools.filter((item) => item !== tool);
      return { ...current, allowedTools: next };
    });
  }

  const editing = draft !== null;

  return (
    <section className="ags-panel" data-agent-studio="true" aria-label={copy.title}>
      <header className="ags-header">
        <div className="ags-header-text">
          <h2>{copy.title}</h2>
          <p>{copy.subtitle}</p>
        </div>
        <div className="ags-header-actions">
          <button type="button" className="wb-btn" data-action="import-agent" onClick={() => void handleImport()}>
            <Upload size={14} strokeWidth={1.75} aria-hidden="true" />
            {copy.importJson}
          </button>
          <button
            type="button"
            className="wb-btn wb-btn--primary"
            data-action="new-agent"
            onClick={() => {
              setError("");
              setNotice("");
              setConfirmDelete(false);
              setDraft(emptyDraft());
            }}
          >
            <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
            {copy.newAgent}
          </button>
        </div>
      </header>

      <div className="ags-toolbar">
        <label className="ags-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={query}
            placeholder={copy.searchPlaceholder}
            aria-label={copy.searchPlaceholder}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </label>
        <div className="wb-segmented" role="group" aria-label={copy.fieldScope}>
          {(["all", "builtin", "user", "project"] as ScopeFilter[]).map((scope) => {
            const label = scope === "all" ? copy.scopeAll
              : scope === "builtin" ? copy.scopeBuiltin
                : scope === "user" ? copy.scopeUser : copy.scopeProject;
            const count = scope === "all" ? profiles.length : profiles.filter((p) => p.scope === scope).length;
            return (
              <button
                key={scope}
                type="button"
                className="wb-segment"
                aria-pressed={scopeFilter === scope}
                onClick={() => setScopeFilter(scope)}
              >
                {label}
                {count > 0 ? <span> {count}</span> : null}
              </button>
            );
          })}
        </div>
      </div>

      {error ? <p className="ags-banner ags-banner--error" role="alert">{error}</p> : null}
      {notice ? <p className="ags-banner ags-banner--notice" role="status">{notice}</p> : null}

      {loading ? (
        <p className="wb-empty" role="status">{copy.loading}</p>
      ) : (
        <div className="ags-layout">
          <div>
            {filtered.length > 0 ? (
              <ul className="ags-list" aria-label={copy.title}>
                {filtered.map((profile) => {
                  const isSelected = !draft?.isNew && profile.id === selectedId;
                  return (
                    <li key={profile.id}>
                      <button
                        type="button"
                        className="ags-card"
                        data-agent-id={profile.id}
                        data-agent-scope={profile.scope}
                        data-selected={isSelected ? "true" : undefined}
                        onClick={() => {
                          setError("");
                          setNotice("");
                          setSelectedId(profile.id);
                          setDraft(profile.scope === "builtin" ? null : draftFromProfile(profile));
                        }}
                      >
                        <div className="ags-card-top">
                          <span className="ags-icon-badge" data-color={profile.color ?? "accent"}>
                            <AgentIcon icon={profile.icon} />
                          </span>
                          <span className="ags-card-title">
                            <strong>{displayName(profile)}</strong>
                            <code>@agent:{profile.id}</code>
                          </span>
                          <span className="wb-badge">{scopeLabel(profile.scope)}</span>
                        </div>
                        {displayDesc(profile) ? <p className="ags-card-desc">{displayDesc(profile)}</p> : null}
                        <div className="ags-card-meta">
                          <span className="wb-badge">{copy.permissions[profile.permissionCeiling ?? "manual"]}</span>
                          <span className="wb-badge">{copy.memoryScopes[profile.memoryScope ?? "project"]}</span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <EmptyState icon={<Bot size={16} strokeWidth={1.75} />} title={copy.emptyTitle} help={copy.emptyHelp} />
            )}
          </div>

          <div className="ags-detail">
            {editing && draft ? (
              <form className="ags-panel" data-agent-editor="true" onSubmit={(event) => void handleSave(event)}>
                <div className="ags-detail-head">
                  <div className="ags-detail-title">
                    <span className="ags-icon-badge" data-color={draft.color}>
                      <AgentIcon icon={draft.icon} />
                    </span>
                    <h3>{draft.isNew ? copy.newAgent : (draft.name || draft.id)}</h3>
                  </div>
                  <div className="ags-detail-actions">
                    {!draft.isNew ? (
                      <>
                        <button type="button" className="wb-btn" onClick={() => handleCopyMention(draft.id)}>
                          <Copy size={13} aria-hidden="true" />
                          {copy.copyMention}
                        </button>
                        <button type="button" className="wb-btn" onClick={() => void handleExport(draft.id)}>
                          <Download size={13} aria-hidden="true" />
                          {copy.exportJson}
                        </button>
                        <button type="button" className="wb-btn" onClick={() => void handleDuplicate(draft.id)}>
                          {copy.duplicate}
                        </button>
                        {confirmDelete ? (
                          <button type="button" className="wb-btn" data-action="confirm-delete-agent" onClick={() => void handleDelete(draft.id)}>
                            <Trash2 size={13} aria-hidden="true" />
                            {copy.confirmDelete}
                          </button>
                        ) : (
                          <button type="button" className="wb-btn wb-btn--ghost" data-action="delete-agent" onClick={() => setConfirmDelete(true)}>
                            <Trash2 size={13} aria-hidden="true" />
                            {copy.delete}
                          </button>
                        )}
                      </>
                    ) : null}
                  </div>
                </div>

                {!draft.isNew ? (
                  <div className="ags-mention-box">
                    <span>{copy.mentionUsageHint.replace("{id}", draft.id)}</span>
                    <code>@agent:{draft.id}</code>
                  </div>
                ) : null}

                <div className="ags-grid-2">
                  <label className="ags-field" htmlFor={`${baseId}-name`}>
                    <span className="ags-field-label">{copy.fieldName}</span>
                    <input
                      id={`${baseId}-name`}
                      className="wb-input"
                      data-field="agent-name"
                      required
                      maxLength={80}
                      value={draft.name}
                      onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })}
                    />
                  </label>
                  <label className="ags-field" htmlFor={`${baseId}-name-zh`}>
                    <span className="ags-field-label">{copy.fieldNameZh}</span>
                    <input
                      id={`${baseId}-name-zh`}
                      className="wb-input"
                      data-field="agent-name-zh"
                      maxLength={80}
                      value={draft.nameZh}
                      onChange={(event) => setDraft({ ...draft, nameZh: event.currentTarget.value })}
                    />
                  </label>
                </div>

                <div className="ags-grid-2">
                  <label className="ags-field" htmlFor={`${baseId}-id`}>
                    <span className="ags-field-label">{copy.fieldId}</span>
                    <input
                      id={`${baseId}-id`}
                      className="wb-input"
                      data-field="agent-id"
                      maxLength={64}
                      disabled={!draft.isNew}
                      placeholder="custom-reviewer"
                      value={draft.id}
                      onChange={(event) => setDraft({ ...draft, id: event.currentTarget.value })}
                    />
                    <small>{copy.fieldIdHelp}</small>
                  </label>
                  <div className="ags-grid-2">
                    <div className="ags-field">
                      <label className="ags-field-label" htmlFor={`${baseId}-scope`}>{copy.fieldScope}</label>
                      <PaneSelect
                        id={`${baseId}-scope`}
                        className="ags-select"
                        label={copy.fieldScope}
                        field="agent-scope"
                        value={draft.scope}
                        onChange={(value) => setDraft({ ...draft, scope: value === "project" ? "project" : "user" })}
                      >
                        <option value="user">{copy.scopeUser}</option>
                        {cwd ? <option value="project">{copy.scopeProject}</option> : null}
                      </PaneSelect>
                    </div>
                    <div className="ags-field">
                      <label className="ags-field-label" htmlFor={`${baseId}-icon`}>{copy.fieldIcon}</label>
                      <PaneSelect
                        id={`${baseId}-icon`}
                        className="ags-select"
                        label={copy.fieldIcon}
                        field="agent-icon"
                        value={draft.icon}
                        onChange={(value) => setDraft({ ...draft, icon: value })}
                      >
                        {ICON_OPTIONS.map((icon) => (
                          <option key={icon} value={icon}>{copy.iconLabels[icon] ?? icon}</option>
                        ))}
                      </PaneSelect>
                    </div>
                  </div>
                </div>

                {draft.scope === "project" ? (
                  <p className="ags-notice-box">{copy.projectTrustNote}</p>
                ) : null}

                <div className="ags-grid-2">
                  <label className="ags-field" htmlFor={`${baseId}-desc`}>
                    <span className="ags-field-label">{copy.fieldDescription}</span>
                    <input
                      id={`${baseId}-desc`}
                      className="wb-input"
                      data-field="agent-description"
                      maxLength={400}
                      value={draft.description}
                      onChange={(event) => setDraft({ ...draft, description: event.currentTarget.value })}
                    />
                  </label>
                  <label className="ags-field" htmlFor={`${baseId}-desc-zh`}>
                    <span className="ags-field-label">{copy.fieldDescriptionZh}</span>
                    <input
                      id={`${baseId}-desc-zh`}
                      className="wb-input"
                      maxLength={400}
                      value={draft.descriptionZh}
                      onChange={(event) => setDraft({ ...draft, descriptionZh: event.currentTarget.value })}
                    />
                  </label>
                </div>

                <label className="ags-field" htmlFor={`${baseId}-prompt`}>
                  <span className="ags-field-label">
                    <span>{copy.fieldSystemPrompt}</span>
                    <small>{copy.fieldPromptChars.replace("{n}", String(draft.systemPrompt.length))}</small>
                  </span>
                  <textarea
                    id={`${baseId}-prompt`}
                    className="wb-textarea ags-prompt-editor"
                    data-field="agent-prompt"
                    required
                    maxLength={32_000}
                    value={draft.systemPrompt}
                    onChange={(event) => setDraft({ ...draft, systemPrompt: event.currentTarget.value })}
                  />
                </label>

                <div className="ags-grid-2">
                  <div className="ags-field">
                    <label className="ags-field-label" htmlFor={`${baseId}-model`}>{copy.fieldModel}</label>
                    <PaneSelect
                      id={`${baseId}-model`}
                      className="ags-select"
                      label={copy.fieldModel}
                      field="agent-model"
                      value={draft.modelKey}
                      onChange={(value) => setDraft({ ...draft, modelKey: value })}
                    >
                      <option value="">{copy.modelInherited}</option>
                      {models.map((item) => {
                        const key = modelKeyOf(item.provider, item.id);
                        return <option key={key} value={key}>{item.name} ({item.provider})</option>;
                      })}
                    </PaneSelect>
                  </div>
                  <div className="ags-field">
                    <label className="ags-field-label" htmlFor={`${baseId}-thinking`}>{copy.fieldThinking}</label>
                    <PaneSelect
                      id={`${baseId}-thinking`}
                      className="ags-select"
                      label={copy.fieldThinking}
                      field="agent-thinking"
                      disabled={!draft.modelKey}
                      value={draft.thinkingLevel}
                      onChange={(value) => setDraft({ ...draft, thinkingLevel: value })}
                    >
                      {THINKING_LEVELS.map((level) => (
                        <option key={level} value={level}>{copy.thinkingLevels[level] ?? level}</option>
                      ))}
                    </PaneSelect>
                  </div>
                </div>

                <div className="ags-grid-2">
                  <div className="ags-field">
                    <label className="ags-field-label" htmlFor={`${baseId}-perm`}>{copy.fieldPermissionCeiling}</label>
                    <PaneSelect
                      id={`${baseId}-perm`}
                      className="ags-select"
                      label={copy.fieldPermissionCeiling}
                      field="agent-permission"
                      value={draft.permissionCeiling}
                      onChange={(value) => {
                        const nextPerm = value as PermissionValue;
                        const nextTools = nextPerm === "plan"
                          ? draft.allowedTools.filter((tool) => tool !== "apply_patch" && tool !== "beichen_powershell")
                          : draft.allowedTools;
                        setDraft({ ...draft, permissionCeiling: nextPerm, allowedTools: nextTools });
                      }}
                    >
                      {PERMISSION_OPTIONS.map((perm) => (
                        <option key={perm} value={perm}>{copy.permissions[perm]}</option>
                      ))}
                    </PaneSelect>
                    <small>{copy.permissionNote}</small>
                  </div>
                  <div className="ags-field">
                    <label className="ags-field-label" htmlFor={`${baseId}-memory`}>{copy.fieldMemoryScope}</label>
                    <PaneSelect
                      id={`${baseId}-memory`}
                      className="ags-select"
                      label={copy.fieldMemoryScope}
                      field="agent-memory"
                      value={draft.memoryScope}
                      onChange={(value) => setDraft({ ...draft, memoryScope: value as MemoryScopeValue })}
                    >
                      {MEMORY_OPTIONS.map((scope) => (
                        <option key={scope} value={scope}>{copy.memoryScopes[scope]}</option>
                      ))}
                    </PaneSelect>
                  </div>
                </div>

                <div className="ags-field">
                  <div className="ags-tools-head">
                    <span className="ags-field-label">{copy.fieldAllowedTools}</span>
                    <div className="ags-tools-presets">
                      <button
                        type="button"
                        className="wb-btn wb-btn--ghost"
                        onClick={() => setDraft({ ...draft, allowedTools: [...READ_ONLY_TOOLS] })}
                      >
                        {copy.toolsPresetReadOnly}
                      </button>
                      <button
                        type="button"
                        className="wb-btn wb-btn--ghost"
                        disabled={draft.permissionCeiling === "plan"}
                        onClick={() => setDraft({ ...draft, allowedTools: [...CODE_EDITOR_TOOLS] })}
                      >
                        {copy.toolsPresetCode}
                      </button>
                      <button
                        type="button"
                        className="wb-btn wb-btn--ghost"
                        disabled={draft.permissionCeiling === "plan"}
                        onClick={() => setDraft({ ...draft, allowedTools: [...ALL_TOOLS] })}
                      >
                        {copy.toolsPresetAll}
                      </button>
                    </div>
                  </div>
                  <div className="ags-tools-grid">
                    {ALL_TOOLS.map((tool) => {
                      const writeBlocked = draft.permissionCeiling === "plan" && (tool === "apply_patch" || tool === "beichen_powershell");
                      return (
                        <label key={tool} className="ags-tool-check" title={tool}>
                          <input
                            type="checkbox"
                            disabled={writeBlocked}
                            checked={!writeBlocked && draft.allowedTools.includes(tool)}
                            onChange={(event) => toggleTool(tool, event.currentTarget.checked)}
                          />
                          <span>{copy.toolLabels[tool] ?? tool}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <label className="ags-field" htmlFor={`${baseId}-tags`}>
                  <span className="ags-field-label">{copy.fieldTags}</span>
                  <input
                    id={`${baseId}-tags`}
                    className="wb-input"
                    placeholder={copy.tagsPlaceholder}
                    value={draft.tagsText}
                    onChange={(event) => setDraft({ ...draft, tagsText: event.currentTarget.value })}
                  />
                </label>

                <footer className="ags-form-footer">
                  {draft.isNew ? (
                    <button
                      type="button"
                      className="wb-btn"
                      disabled={saving}
                      onClick={() => setDraft(selected && selected.scope !== "builtin" ? draftFromProfile(selected) : null)}
                    >
                      {copy.cancel}
                    </button>
                  ) : null}
                  <button type="submit" className="wb-btn wb-btn--primary" data-action="save-agent" disabled={saving}>
                    {saving ? copy.saving : copy.save}
                  </button>
                </footer>
              </form>
            ) : selected ? (
              <div className="ags-panel" data-agent-preview={selected.id}>
                <div className="ags-detail-head">
                  <div className="ags-detail-title">
                    <span className="ags-icon-badge" data-color={selected.color ?? "accent"}>
                      <AgentIcon icon={selected.icon} />
                    </span>
                    <div>
                      <h3>{displayName(selected)}</h3>
                      <span className="wb-badge">{scopeLabel(selected.scope)}</span>
                    </div>
                  </div>
                  <div className="ags-detail-actions">
                    <button type="button" className="wb-btn" onClick={() => handleCopyMention(selected.id)}>
                      <Copy size={13} aria-hidden="true" />
                      {copy.copyMention}
                    </button>
                    <button type="button" className="wb-btn" onClick={() => void handleExport(selected.id)}>
                      <Download size={13} aria-hidden="true" />
                      {copy.exportJson}
                    </button>
                    <button
                      type="button"
                      className="wb-btn wb-btn--primary"
                      data-action="duplicate-agent"
                      onClick={() => void handleDuplicate(selected.id)}
                    >
                      {copy.duplicateToCustomize}
                    </button>
                  </div>
                </div>

                <p className="ags-notice-box">{copy.readonlyNotice}</p>

                <div className="ags-mention-box">
                  <span>{copy.mentionUsageHint.replace("{id}", selected.id)}</span>
                  <code>@agent:{selected.id}</code>
                </div>

                <dl className="ags-meta-dl">
                  <div>
                    <dt>{copy.fieldPermissionCeiling}</dt>
                    <dd>{copy.permissions[selected.permissionCeiling ?? "manual"]}</dd>
                  </div>
                  <div>
                    <dt>{copy.fieldMemoryScope}</dt>
                    <dd>{copy.memoryScopes[selected.memoryScope ?? "project"]}</dd>
                  </div>
                  <div>
                    <dt>{copy.fieldModel}</dt>
                    <dd>{selected.model ? `${selected.model.provider}/${selected.model.modelId}` : copy.modelInherited}</dd>
                  </div>
                </dl>

                <div className="ags-field">
                  <span className="ags-field-label">{copy.fieldSystemPrompt}</span>
                  <pre className="ags-readonly-prompt">{selected.systemPrompt}</pre>
                </div>

                {selected.allowedTools?.length ? (
                  <div className="ags-field">
                    <span className="ags-field-label">{copy.fieldAllowedTools}</span>
                    <div className="ags-card-meta">
                      {selected.allowedTools.map((tool) => (
                        <span key={tool} className="wb-badge">{tool}</span>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="wb-empty">{copy.selectHint}</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
