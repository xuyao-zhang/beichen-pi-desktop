import { useCallback, useEffect, useId, useMemo, useState } from "react";
import {
  Brain,
  Eye,
  Link2,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { Locale } from "../types.ts";
import { EmptyState } from "../design/EmptyState.tsx";
import { PaneSelect } from "../design/MenuSelect.tsx";
import { Switch } from "../settings/controls/Switch.tsx";
import { memoryCopyOf } from "./memoryCopy.ts";
import {
  MEMORY_KINDS,
  MEMORY_RELATIONS,
  MEMORY_TIERS,
  type MemoryDraft,
  type MemoryGraphEdge,
  type MemoryGraphNode,
  type MemoryInjectionPreview,
  type MemoryKind,
  type MemoryScope,
  type MemoryScopeFilter,
  type MemoryTier,
} from "./memoryTypes.ts";
import "./memory.css";

export interface MemoryPanelProps {
  locale: Locale;
  cwd?: string;
  placement?: "customize" | "inspector";
}

function emptyDraft(hasCwd: boolean): MemoryDraft {
  return {
    title: "",
    content: "",
    scope: hasCwd ? "project" : "global",
    tier: "semantic",
    kind: "fact",
    tagsText: "",
    confidence: 0.9,
    pinned: false,
  };
}

function parseTagsText(raw: string): string[] {
  return raw
    .split(/[,，\n]/g)
    .map((item) => item.trim())
    .filter(Boolean);
}

export default function MemoryPanel({ locale, cwd, placement = "customize" }: MemoryPanelProps) {
  const copy = memoryCopyOf(locale);
  const baseId = useId().replace(/:/g, "");
  const memoryApi = typeof window !== "undefined" ? window.beichen?.memory : undefined;
  const hasCwd = Boolean(cwd && cwd.trim());

  const [nodes, setNodes] = useState<MemoryGraphNode[]>([]);
  const [edges, setEdges] = useState<MemoryGraphEdge[]>([]);
  const [stats, setStats] = useState<MemoryStats>({ total: 0, globalCount: 0, projectCount: 0, edgeCount: 0, pinnedCount: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>("");

  const [scopeFilter, setScopeFilter] = useState<MemoryScopeFilter>("all");
  const [kindFilter, setKindFilter] = useState<MemoryKind | "all">("all");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  const [draft, setDraft] = useState<MemoryDraft | null>(null);
  const [saving, setSaving] = useState(false);

  const [linkingFromId, setLinkingFromId] = useState<string | null>(null);
  const [linkTargetId, setLinkTargetId] = useState("");
  const [linkRelation, setLinkRelation] = useState<string>(MEMORY_RELATIONS[0]);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);

  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewPrompt, setPreviewPrompt] = useState("");
  const [previewBudget, setPreviewBudget] = useState(900);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewData, setPreviewData] = useState<MemoryInjectionPreview | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 120);
    return () => window.clearTimeout(timer);
  }, [query]);

  const loadMemories = useCallback(async () => {
    if (!memoryApi) {
      setLoading(false);
      return;
    }
    try {
      const result = await memoryApi.list({
        scope: scopeFilter,
        ...(kindFilter !== "all" ? { kind: kindFilter } : {}),
        ...(debouncedQuery ? { query: debouncedQuery } : {}),
        limit: 120,
      });
      setNodes((result.nodes ?? []) as MemoryGraphNode[]);
      setEdges((result.edges ?? []) as MemoryGraphEdge[]);
      setStats(result.stats ?? { total: 0, globalCount: 0, projectCount: 0, edgeCount: 0, pinnedCount: 0 });
      setError("");
    } catch {
      setError(copy.errorLoad);
    } finally {
      setLoading(false);
    }
  }, [memoryApi, scopeFilter, kindFilter, debouncedQuery, copy.errorLoad]);

  const refreshPreview = useCallback(async (promptText = previewPrompt, budgetValue = previewBudget) => {
    if (!memoryApi) return;
    setPreviewLoading(true);
    try {
      const data = await memoryApi.injectPreview({
        prompt: promptText.trim() || undefined,
        tokenBudget: budgetValue,
      });
      setPreviewData(data as MemoryInjectionPreview);
    } catch {
      setError(copy.errorPreview);
    } finally {
      setPreviewLoading(false);
    }
  }, [memoryApi, previewPrompt, previewBudget, copy.errorPreview]);

  useEffect(() => {
    void loadMemories();
  }, [loadMemories, cwd]);

  useEffect(() => {
    if (!memoryApi) return;
    const unsubscribe = memoryApi.onChanged(() => {
      void loadMemories();
      if (previewOpen) void refreshPreview();
    });
    return unsubscribe;
  }, [memoryApi, loadMemories, previewOpen, refreshPreview]);

  useEffect(() => {
    if (previewOpen) {
      void refreshPreview(previewPrompt, previewBudget);
    }
  }, [previewOpen, previewBudget, refreshPreview]);

  const nodeById = useMemo(() => {
    const map = new Map<string, MemoryGraphNode>();
    for (const node of nodes) map.set(node.id, node);
    return map;
  }, [nodes]);

  const edgesByNode = useMemo(() => {
    const map = new Map<string, Array<{ edge: MemoryGraphEdge; direction: "out" | "in"; otherId: string }>>();
    for (const edge of edges) {
      const from = edge.fromId || edge.sourceId || "";
      const to = edge.toId || edge.targetId || "";
      if (!from || !to) continue;
      if (!map.has(from)) map.set(from, []);
      if (!map.has(to)) map.set(to, []);
      map.get(from)!.push({ edge, direction: "out", otherId: to });
      map.get(to)!.push({ edge, direction: "in", otherId: from });
    }
    return map;
  }, [edges]);

  function openCreate() {
    setError("");
    setConfirmDeleteId(null);
    setLinkingFromId(null);
    setDraft(emptyDraft(hasCwd));
  }

  function openEdit(node: MemoryGraphNode) {
    setError("");
    setConfirmDeleteId(null);
    setLinkingFromId(null);
    setDraft({
      id: node.id,
      title: node.title,
      content: node.content,
      scope: node.scope,
      tier: (node.tier ?? "semantic") as MemoryTier,
      kind: (MEMORY_KINDS.includes(node.kind as MemoryKind) ? node.kind : "fact") as MemoryKind,
      tagsText: (node.tags ?? []).join(", "),
      confidence: node.confidence ?? 0.85,
      pinned: Boolean(node.pinned),
    });
  }

  async function handleSaveDraft() {
    if (!memoryApi || !draft) return;
    const title = draft.title.trim();
    const content = draft.content.trim();
    if (!title || !content) {
      setError(copy.validationMissingFields);
      return;
    }
    setSaving(true);
    setError("");
    try {
      const tags = parseTagsText(draft.tagsText);
      if (draft.id) {
        await memoryApi.update({
          id: draft.id,
          title,
          content,
          tags,
          pinned: draft.pinned,
          confidence: draft.confidence,
          ...({ kind: draft.kind, tier: draft.tier, scope: draft.scope } as Record<string, unknown>),
        });
      } else {
        await memoryApi.save({
          scope: draft.scope,
          kind: draft.kind,
          title,
          content,
          tags,
          pinned: draft.pinned,
          confidence: draft.confidence,
          ...({ tier: draft.tier } as Record<string, unknown>),
        });
      }
      setDraft(null);
      await loadMemories();
      if (previewOpen) await refreshPreview();
    } catch {
      setError(copy.errorSave);
    } finally {
      setSaving(false);
    }
  }

  async function handleTogglePin(node: MemoryGraphNode) {
    if (!memoryApi) return;
    setError("");
    try {
      await memoryApi.update({ id: node.id, pinned: !node.pinned });
      await loadMemories();
      if (previewOpen) await refreshPreview();
    } catch {
      setError(copy.errorSave);
    }
  }

  async function handleDelete(id: string) {
    if (!memoryApi) return;
    setError("");
    try {
      await memoryApi.remove(id);
      setConfirmDeleteId(null);
      if (draft?.id === id) setDraft(null);
      if (linkingFromId === id) setLinkingFromId(null);
      await loadMemories();
      if (previewOpen) await refreshPreview();
    } catch {
      setError(copy.errorRemove);
    }
  }

  async function handleAddLink(fromId: string) {
    if (!memoryApi || !linkTargetId || linkTargetId === fromId) return;
    setError("");
    try {
      await memoryApi.link({ fromId, toId: linkTargetId, relation: linkRelation });
      setLinkingFromId(null);
      setLinkTargetId("");
      await loadMemories();
      if (previewOpen) await refreshPreview();
    } catch {
      setError(copy.errorLink);
    }
  }

  function focusNode(targetId: string) {
    setHighlightedId(targetId);
    const el = document.getElementById(`${baseId}-node-${targetId}`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    window.setTimeout(() => {
      setHighlightedId((current) => (current === targetId ? null : current));
    }, 1800);
  }

  const isCompact = placement === "inspector";

  if (!memoryApi) {
    return (
      <div className={`mem-panel ${isCompact ? "mem-panel--inspector" : ""}`} data-memory-panel="">
        <EmptyState icon={<Brain size={16} strokeWidth={1.75} />} title={copy.unavailableTitle} help={copy.unavailableHelp} />
      </div>
    );
  }

  const budgetMax = previewData?.budget ?? previewBudget;
  const budgetRatio = budgetMax > 0 ? Math.min(100, Math.round(((previewData?.tokens ?? 0) / budgetMax) * 100)) : 0;

  return (
    <div className={`mem-panel ${isCompact ? "mem-panel--inspector" : ""}`} data-memory-panel="" data-placement={placement}>
      <header className="mem-head">
        <div className="mem-head-text">
          <h2>{isCompact ? copy.compactTitle : copy.heading}</h2>
          {!isCompact ? <p>{copy.subtitle}</p> : null}
        </div>
        <div className="mem-head-actions">
          <button
            type="button"
            className="wb-btn wb-btn--secondary"
            aria-pressed={previewOpen}
            onClick={() => setPreviewOpen((open) => !open)}
          >
            <Eye size={14} strokeWidth={1.75} />
            {copy.previewToggle}
          </button>
          <button type="button" className="wb-btn wb-btn--primary" onClick={openCreate}>
            <Plus size={14} strokeWidth={1.75} />
            {copy.addMemory}
          </button>
          <button
            type="button"
            className="wb-icon-btn"
            aria-label={copy.refresh}
            title={copy.refresh}
            onClick={() => void loadMemories()}
          >
            <RefreshCw size={14} strokeWidth={1.75} />
          </button>
        </div>
      </header>

      <div className="mem-stats" aria-label={copy.heading}>
        <span className="wb-badge">{copy.statsTotal(stats.total)}</span>
        <span className="wb-badge">{copy.statsProject(stats.projectCount)}</span>
        <span className="wb-badge">{copy.statsGlobal(stats.globalCount)}</span>
        <span className="wb-badge wb-badge--success">{copy.statsPinned(stats.pinnedCount ?? 0)}</span>
        <span className="wb-badge">{copy.statsLinks(stats.edgeCount)}</span>
      </div>

      <div className="mem-toolbar">
        <div className="mem-search">
          <Search size={14} strokeWidth={1.75} className="mem-search-icon" aria-hidden="true" />
          <input
            type="search"
            className="wb-input mem-search-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={copy.searchPlaceholder}
            aria-label={copy.searchLabel}
          />
        </div>

        <div className="wb-segmented" role="group" aria-label={copy.fieldScope}>
          {(["all", "project", "global"] as const).map((scope) => (
            <button
              key={scope}
              type="button"
              className="wb-segment"
              aria-pressed={scopeFilter === scope}
              onClick={() => setScopeFilter(scope)}
            >
              {copy.scopes[scope]}
            </button>
          ))}
        </div>

        <PaneSelect
          className="mem-select"
          label={copy.kindFilterLabel}
          field="memory-kind-filter"
          value={kindFilter}
          onChange={(value) => setKindFilter(value as MemoryKind | "all")}
        >
          <option value="all">{copy.kinds.all}</option>
          {MEMORY_KINDS.map((kind) => (
            <option key={kind} value={kind}>{copy.kinds[kind]}</option>
          ))}
        </PaneSelect>
      </div>

      {error ? <div className="mem-error" role="alert">{error}</div> : null}

      {previewOpen ? (
        <section className="mem-drawer" aria-label={copy.previewTitle} data-memory-injection-preview="">
          <div className="mem-drawer-head">
            <div>
              <h3 className="mem-drawer-title">{copy.previewTitle}</h3>
              <p className="mem-drawer-desc">{copy.previewDescription}</p>
            </div>
            <button
              type="button"
              className="wb-icon-btn"
              aria-label={copy.cancel}
              onClick={() => setPreviewOpen(false)}
            >
              <X size={14} strokeWidth={1.75} />
            </button>
          </div>

          <div className="mem-drawer-controls">
            <input
              type="text"
              className="mem-input"
              value={previewPrompt}
              onChange={(event) => setPreviewPrompt(event.target.value)}
              placeholder={copy.previewPromptPlaceholder}
              onKeyDown={(event) => {
                if (event.key === "Enter") void refreshPreview(previewPrompt, previewBudget);
              }}
            />
            <PaneSelect
              className="mem-select"
              label={copy.previewBudgetLabel}
              field="memory-preview-budget"
              value={previewBudget}
              onChange={(value) => setPreviewBudget(Number(value))}
            >
              <option value={600}>600</option>
              <option value={900}>900</option>
              <option value={1200}>1200</option>
              <option value={1800}>1800</option>
            </PaneSelect>
            <button
              type="button"
              className="wb-btn wb-btn--secondary"
              disabled={previewLoading}
              onClick={() => void refreshPreview(previewPrompt, previewBudget)}
            >
              {copy.previewRun}
            </button>
          </div>

          <div className="mem-budget-meter">
            <div className="mem-budget-row">
              <span>{copy.previewTokensSummary(previewData?.tokens ?? 0, budgetMax, previewData?.nodeIds?.length ?? 0)}</span>
              <span>{budgetRatio}%</span>
            </div>
            <div className="mem-budget-track" aria-hidden="true">
              <div className="mem-budget-fill" style={{ width: `${budgetRatio}%` }} />
            </div>
          </div>

          {previewData && previewData.text ? (
            <>
              {previewData.items?.length ? (
                <div className="mem-preview-items">
                  {previewData.items.map((item) => (
                    <div key={item.id} className="mem-preview-item">
                      <span className="mem-preview-item-title">{item.title}</span>
                      <div className="mem-preview-item-meta">
                        <span className="wb-badge">{copy.scopes[item.scope]}</span>
                        {(item.reasons ?? []).map((reason) => (
                          <span key={reason} className="wb-badge">{copy.reasonLabels[reason] ?? reason}</span>
                        ))}
                        {item.tokens ? <span className="wb-badge">{copy.previewItemTokens(item.tokens)}</span> : null}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
              <pre className="mem-preview-code" aria-label={copy.previewBlockLabel}>{previewData.text}</pre>
            </>
          ) : (
            <p className="mem-note">{copy.previewEmpty}</p>
          )}
        </section>
      ) : null}

      {draft ? (
        <section className="mem-form" aria-label={draft.id ? copy.editTitle : copy.createTitle} data-memory-editor="">
          <div className="mem-form-head">
            <h3>{draft.id ? copy.editTitle : copy.createTitle}</h3>
            <button type="button" className="wb-icon-btn" aria-label={copy.cancel} onClick={() => setDraft(null)}>
              <X size={14} strokeWidth={1.75} />
            </button>
          </div>

          {!hasCwd ? <p className="mem-note">{copy.projectUnavailableNote}</p> : null}

          <div className="mem-field">
            <label htmlFor={`${baseId}-title`}>{copy.fieldTitle}</label>
            <input
              id={`${baseId}-title`}
              type="text"
              className="mem-input"
              value={draft.title}
              maxLength={240}
              placeholder={copy.fieldTitlePlaceholder}
              onChange={(event) => setDraft({ ...draft, title: event.target.value })}
            />
          </div>

          <div className="mem-field">
            <label htmlFor={`${baseId}-content`}>{copy.fieldContent}</label>
            <textarea
              id={`${baseId}-content`}
              className="mem-textarea"
              value={draft.content}
              placeholder={copy.fieldContentPlaceholder}
              onChange={(event) => setDraft({ ...draft, content: event.target.value })}
            />
          </div>

          <div className="mem-field-grid">
            <div className="mem-field">
              <label htmlFor={`${baseId}-scope`}>{copy.fieldScope}</label>
              <PaneSelect
                id={`${baseId}-scope`}
                className="mem-select"
                label={copy.fieldScope}
                field="memory-scope"
                value={draft.scope}
                onChange={(value) => setDraft({ ...draft, scope: value as MemoryScope })}
              >
                {hasCwd ? <option value="project">{copy.scopes.project}</option> : null}
                <option value="global">{copy.scopes.global}</option>
              </PaneSelect>
            </div>

            <div className="mem-field">
              <label htmlFor={`${baseId}-tier`}>{copy.fieldTier}</label>
              <PaneSelect
                id={`${baseId}-tier`}
                className="mem-select"
                label={copy.fieldTier}
                field="memory-tier"
                value={draft.tier}
                onChange={(value) => setDraft({ ...draft, tier: value as MemoryTier })}
              >
                {MEMORY_TIERS.map((tier) => (
                  <option key={tier} value={tier}>{copy.tiers[tier]}</option>
                ))}
              </PaneSelect>
            </div>

            <div className="mem-field">
              <label htmlFor={`${baseId}-kind`}>{copy.fieldKind}</label>
              <PaneSelect
                id={`${baseId}-kind`}
                className="mem-select"
                label={copy.fieldKind}
                field="memory-kind"
                value={draft.kind}
                onChange={(value) => setDraft({ ...draft, kind: value as MemoryKind })}
              >
                {MEMORY_KINDS.map((kind) => (
                  <option key={kind} value={kind}>{copy.kinds[kind]}</option>
                ))}
              </PaneSelect>
            </div>

            <div className="mem-field">
              <label htmlFor={`${baseId}-conf`}>{copy.fieldConfidence}</label>
              <PaneSelect
                id={`${baseId}-conf`}
                className="mem-select"
                label={copy.fieldConfidence}
                field="memory-confidence"
                value={String(draft.confidence)}
                onChange={(value) => setDraft({ ...draft, confidence: Number(value) })}
              >
                <option value="1">100%</option>
                <option value="0.9">90%</option>
                <option value="0.8">80%</option>
                <option value="0.7">70%</option>
                <option value="0.5">50%</option>
              </PaneSelect>
            </div>
          </div>

          <div className="mem-field">
            <label htmlFor={`${baseId}-tags`}>{copy.fieldTags}</label>
            <input
              id={`${baseId}-tags`}
              type="text"
              className="mem-input"
              value={draft.tagsText}
              placeholder={copy.fieldTagsPlaceholder}
              onChange={(event) => setDraft({ ...draft, tagsText: event.target.value })}
            />
          </div>

          <div className="mem-switch-row">
            <div className="mem-switch-copy">
              <span className="mem-switch-title">{copy.fieldPinned}</span>
              <span className="mem-switch-help">{copy.fieldPinnedHelp}</span>
            </div>
            <Switch
              checked={draft.pinned}
              label={copy.fieldPinned}
              onChange={(checked) => setDraft({ ...draft, pinned: checked })}
            />
          </div>

          <div className="mem-form-actions">
            <button type="button" className="wb-btn wb-btn--ghost" onClick={() => setDraft(null)}>
              {copy.cancel}
            </button>
            <button
              type="button"
              className="wb-btn wb-btn--primary"
              disabled={saving}
              onClick={() => void handleSaveDraft()}
            >
              {saving ? copy.saving : copy.save}
            </button>
          </div>
        </section>
      ) : null}

      {loading ? (
        <p className="mem-note" role="status">{copy.loading}</p>
      ) : nodes.length === 0 ? (
        <EmptyState
          icon={<Brain size={16} strokeWidth={1.75} />}
          title={debouncedQuery || scopeFilter !== "all" || kindFilter !== "all" ? copy.noMatchesTitle : copy.noMemoriesTitle}
          help={debouncedQuery || scopeFilter !== "all" || kindFilter !== "all" ? copy.noMatchesHelp : copy.noMemoriesHelp}
        >
          {!debouncedQuery && scopeFilter === "all" && kindFilter === "all" ? (
            <button type="button" className="wb-btn wb-btn--primary" onClick={openCreate}>
              <Plus size={14} strokeWidth={1.75} />
              {copy.addMemory}
            </button>
          ) : null}
        </EmptyState>
      ) : (
        <ul className="mem-list">
          {nodes.map((node) => {
            const nodeEdges = edgesByNode.get(node.id) ?? [];
            const tierKey = (node.tier && MEMORY_TIERS.includes(node.tier) ? node.tier : "semantic") as MemoryTier;
            const kindKey = (MEMORY_KINDS.includes(node.kind as MemoryKind) ? node.kind : "fact") as MemoryKind;
            const otherCandidates = nodes.filter((candidate) => candidate.id !== node.id);

            return (
              <li
                key={node.id}
                id={`${baseId}-node-${node.id}`}
                className={`mem-card${node.pinned ? " is-pinned" : ""}${highlightedId === node.id ? " is-highlighted" : ""}`}
                data-memory-id={node.id}
              >
                <div className="mem-card-top">
                  <h3 className="mem-card-title">{node.title}</h3>
                  <div className="mem-card-actions">
                    <button
                      type="button"
                      className="wb-icon-btn"
                      aria-label={node.pinned ? copy.unpin : copy.pin}
                      aria-pressed={node.pinned}
                      title={node.pinned ? copy.unpin : copy.pin}
                      onClick={() => void handleTogglePin(node)}
                    >
                      {node.pinned ? <PinOff size={14} strokeWidth={1.75} /> : <Pin size={14} strokeWidth={1.75} />}
                    </button>
                    <button
                      type="button"
                      className="wb-icon-btn"
                      aria-label={copy.edit}
                      title={copy.edit}
                      onClick={() => openEdit(node)}
                    >
                      <Pencil size={14} strokeWidth={1.75} />
                    </button>
                    {otherCandidates.length > 0 ? (
                      <button
                        type="button"
                        className="wb-icon-btn"
                        aria-label={copy.link}
                        aria-expanded={linkingFromId === node.id}
                        title={copy.link}
                        onClick={() => {
                          setLinkingFromId((current) => (current === node.id ? null : node.id));
                          setLinkTargetId(otherCandidates[0]?.id ?? "");
                        }}
                      >
                        <Link2 size={14} strokeWidth={1.75} />
                      </button>
                    ) : null}
                    {confirmDeleteId === node.id ? (
                      <button
                        type="button"
                        className="wb-btn wb-btn--danger"
                        onClick={() => void handleDelete(node.id)}
                      >
                        {copy.confirmRemove}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="wb-icon-btn"
                        aria-label={copy.remove}
                        title={copy.remove}
                        onClick={() => setConfirmDeleteId(node.id)}
                      >
                        <Trash2 size={14} strokeWidth={1.75} />
                      </button>
                    )}
                  </div>
                </div>

                <div className="mem-card-badges">
                  <span className="wb-badge">{copy.scopes[node.scope]}</span>
                  <span className="wb-badge">{copy.tiers[tierKey]}</span>
                  <span className={`wb-badge${kindKey === "pitfall" ? " wb-badge--wait" : ""}`}>
                    {copy.kinds[kindKey]}
                  </span>
                  {node.pinned ? <span className="wb-badge wb-badge--success">{copy.pinnedBadge}</span> : null}
                </div>

                <p className="mem-card-content">{node.content}</p>

                {node.tags.length > 0 ? (
                  <div className="mem-tags">
                    {node.tags.map((tag) => (
                      <span key={tag} className="wb-badge">#{tag}</span>
                    ))}
                  </div>
                ) : null}

                {nodeEdges.length > 0 ? (
                  <div className="mem-edges">
                    <span className="mem-edges-label">{copy.linkedMemories}</span>
                    <div className="mem-edge-list">
                      {nodeEdges.map(({ edge, direction, otherId }) => {
                        const target = nodeById.get(otherId);
                        const relLabel = copy.relations[edge.relation] ?? edge.relation;
                        return (
                          <button
                            key={edge.id + direction}
                            type="button"
                            className="mem-edge-chip"
                            onClick={() => focusNode(otherId)}
                          >
                            <span className="mem-edge-rel">
                              {direction === "out" ? `${copy.outgoing} · ${relLabel}` : `${copy.incoming} · ${relLabel}`}
                            </span>
                            <span className="mem-edge-target">{target?.title ?? otherId}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {linkingFromId === node.id ? (
                  <div className="mem-link-inline" data-memory-link-form="">
                    <div className="mem-link-row">
                      <PaneSelect
                        className="mem-select"
                        label={copy.linkRelationLabel}
                        field="memory-link-relation"
                        value={linkRelation}
                        onChange={(value) => setLinkRelation(value)}
                      >
                        {MEMORY_RELATIONS.map((rel) => (
                          <option key={rel} value={rel}>{copy.relations[rel] ?? rel}</option>
                        ))}
                      </PaneSelect>
                      <PaneSelect
                        className="mem-select"
                        label={copy.linkTargetLabel}
                        field="memory-link-target"
                        value={linkTargetId}
                        onChange={(value) => setLinkTargetId(value)}
                      >
                        {otherCandidates.map((candidate) => (
                          <option key={candidate.id} value={candidate.id}>{candidate.title}</option>
                        ))}
                      </PaneSelect>
                    </div>
                    <div className="mem-form-actions">
                      <button
                        type="button"
                        className="wb-btn wb-btn--ghost"
                        onClick={() => setLinkingFromId(null)}
                      >
                        {copy.cancel}
                      </button>
                      <button
                        type="button"
                        className="wb-btn wb-btn--primary"
                        disabled={!linkTargetId}
                        onClick={() => void handleAddLink(node.id)}
                      >
                        {copy.linkSubmit}
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="mem-card-foot">
                  <span>{copy.confidenceLabel(Math.round((node.confidence ?? 0.85) * 100))}</span>
                  {typeof node.recallCount === "number" && node.recallCount > 0 ? (
                    <span>{copy.recalledCount(node.recallCount)}</span>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
