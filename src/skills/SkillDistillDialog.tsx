import { useEffect, useRef, useState } from "react";
import { Check, Download, Sparkles, TriangleAlert, X } from "lucide-react";
import { WorkbenchDialog, WorkbenchIconButton } from "../WorkbenchControls";
import type { Locale } from "../types";
import { getSkillDistillCopy } from "./skillDistillCopy";
import "./skillDistill.css";

export interface SkillDistillDialogProps {
  open: boolean;
  locale: Locale;
  onClose: () => void;
}

interface PitfallItem {
  symptom: string;
  avoidance: string;
}

interface ValidationState {
  valid: boolean;
  errors: string[];
  checking?: boolean;
}

function syncSlugInMarkdown(markdown: string, nextSlug: string): string {
  if (!nextSlug) return markdown;
  return markdown.replace(/^(\s*---\r?\n[\s\S]*?^name:\s*)([^\r\n]+)$/m, `$1${nextSlug}`);
}

function triggerJsonDownload(filename: string, content: string) {
  try {
    const blob = new Blob([content], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    // Non-browser or headless fallback handled silently.
  }
}

function defaultTemplate(locale: Locale): { slug: string; title: string; markdown: string } {
  if (locale === "zh") {
    return {
      slug: "verified-workflow",
      title: "已验证工作流技能",
      markdown: [
        "---",
        "name: verified-workflow",
        'description: "可复用的多步检查、编辑与验证工作流技能。"',
        "user-invocable: true",
        "---",
        "",
        "# 已验证工作流技能",
        "",
        "## 适用场景",
        "需要按固定步骤检查代码、实施最小改动并运行测试验证的任务。",
        "",
        "## 执行步骤",
        "1. 检查 `{{target_file}}` 确认现有约束与接口。",
        "2. 应用最小改动并保持类型兼容。",
        "3. 执行 `{{verify_cmd}}` 验证零失败。",
        "",
        "## 避坑规则",
        "- 修改前先核对文件路径与换行格式，避免补丁匹配失败。",
        "",
      ].join("\n"),
    };
  }
  return {
    slug: "verified-workflow",
    title: "Verified workflow skill",
    markdown: [
      "---",
      "name: verified-workflow",
      'description: "Reusable inspect, edit, and verify workflow playbook."',
      "user-invocable: true",
      "---",
      "",
      "# Verified workflow skill",
      "",
      "## When to use",
      "Tasks that require inspecting target files, applying focused edits, and running verification.",
      "",
      "## Playbook steps",
      "1. Inspect `{{target_file}}` to confirm contracts and edge cases.",
      "2. Apply minimal edits preserving existing interfaces.",
      "3. Run `{{verify_cmd}}` and confirm exit code 0.",
      "",
      "## Pitfalls to avoid",
      "- Verify exact file paths and line endings before editing to prevent patch mismatches.",
      "",
    ].join("\n"),
  };
}

export function SkillDistillDialog({ open, locale, onClose }: SkillDistillDialogProps) {
  const copy = getSkillDistillCopy(locale);
  const [loading, setLoading] = useState(false);
  const [slug, setSlug] = useState("verified-workflow");
  const [title, setTitle] = useState("");
  const [markdown, setMarkdown] = useState("");
  const [scope, setScope] = useState<"project" | "user">("project");
  const [rawTokens, setRawTokens] = useState(0);
  const [distilledTokens, setDistilledTokens] = useState(0);
  const [compressionRatio, setCompressionRatio] = useState(1);
  const [prunedRetries, setPrunedRetries] = useState(0);
  const [pitfalls, setPitfalls] = useState<PitfallItem[]>([]);
  const [packJson, setPackJson] = useState("");
  const [packFilename, setPackFilename] = useState("verified-workflow.beichen-skill-pack.json");
  const [emptyTrajectory, setEmptyTrajectory] = useState(false);
  const [validation, setValidation] = useState<ValidationState>({ valid: true, errors: [] });
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ tone: "good" | "fail"; text: string } | null>(null);
  const validateTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setStatusMessage(null);
    const api = window.beichen?.skillDistiller;
    const load = async () => {
      try {
        const result = api ? await api.distill({ locale } as Record<string, unknown>) : null;
        if (!alive) return;
        const totalCalls = typeof result?.totalToolCalls === "number" ? result.totalToolCalls : 0;
        if (result && typeof result.markdown === "string" && result.markdown.trim()) {
          setSlug(typeof result.slug === "string" ? result.slug : "verified-workflow");
          setTitle(typeof result.title === "string" ? result.title : "");
          setMarkdown(result.markdown);
          setRawTokens(typeof result.rawTokens === "number" ? result.rawTokens : 0);
          setDistilledTokens(typeof result.distilledTokens === "number" ? result.distilledTokens : 0);
          setCompressionRatio(typeof result.compressionRatio === "number" ? result.compressionRatio : 1);
          setPrunedRetries(typeof result.prunedRetries === "number" ? result.prunedRetries : 0);
          setPitfalls(Array.isArray(result.pitfalls) ? (result.pitfalls as PitfallItem[]) : []);
          setPackJson(typeof result.packJson === "string" ? result.packJson : "");
          setPackFilename(typeof result.packFilename === "string" ? result.packFilename : `${result.slug || "skill"}.beichen-skill-pack.json`);
          setEmptyTrajectory(totalCalls === 0);
          const v = result.validation as ValidationState | undefined;
          setValidation(v ? { valid: Boolean(v.valid), errors: Array.isArray(v.errors) ? v.errors : [] } : { valid: true, errors: [] });
        } else {
          const fallback = defaultTemplate(locale);
          setSlug(fallback.slug);
          setTitle(fallback.title);
          setMarkdown(fallback.markdown);
          setEmptyTrajectory(true);
          setValidation({ valid: true, errors: [] });
        }
      } catch {
        if (!alive) return;
        const fallback = defaultTemplate(locale);
        setSlug(fallback.slug);
        setTitle(fallback.title);
        setMarkdown(fallback.markdown);
        setEmptyTrajectory(true);
      } finally {
        if (alive) setLoading(false);
      }
    };
    void load();
    return () => { alive = false; };
  }, [locale, open]);

  // Debounced live format.cjs validation whenever slug or markdown changes.
  useEffect(() => {
    if (!open || loading || !markdown) return;
    window.clearTimeout(validateTimer.current);
    const api = window.beichen?.skillDistiller;
    if (!api) return;
    setValidation((prev) => ({ ...prev, checking: true }));
    validateTimer.current = window.setTimeout(() => {
      void api
        .distill({ slug, markdown, validateOnly: true } as Record<string, unknown>)
        .then((res) => {
          const v = res?.validation as ValidationState | undefined;
          if (v) setValidation({ valid: Boolean(v.valid), errors: Array.isArray(v.errors) ? v.errors : [], checking: false });
        })
        .catch(() => {
          setValidation({ valid: false, errors: ["skill_manifest_invalid"], checking: false });
        });
    }, 180);
    return () => window.clearTimeout(validateTimer.current);
  }, [loading, markdown, open, slug]);

  if (!open) return null;

  const handleSlugChange = (next: string) => {
    const cleaned = next.toLowerCase().replace(/[^a-z0-9-]/g, "");
    setSlug(cleaned);
    setMarkdown((current) => syncSlugInMarkdown(current, cleaned));
  };

  const handleSave = async () => {
    const api = window.beichen?.skillDistiller;
    if (!api || !validation.valid || saving) return;
    setSaving(true);
    setStatusMessage(null);
    try {
      const saved = await api.saveSkill({ slug, title: title || slug, markdown, scope });
      if (typeof saved?.packJson === "string") setPackJson(saved.packJson);
      if (typeof saved?.packFilename === "string") setPackFilename(saved.packFilename);
      setStatusMessage({
        tone: "good",
        text: copy.savedBanner(slug, Boolean(saved?.savedToLibrary)),
      });
    } catch {
      setStatusMessage({ tone: "fail", text: copy.saveFailed });
    } finally {
      setSaving(false);
    }
  };

  const handleExportPack = async () => {
    if (!validation.valid) {
      setStatusMessage({ tone: "fail", text: copy.exportFailed });
      return;
    }
    const api = window.beichen?.skillDistiller;
    try {
      let exportedJson = packJson;
      let exportedName = packFilename || `${slug}.beichen-skill-pack.json`;
      if (api) {
        const res = await api.distill({ slug, markdown, exportPack: true } as Record<string, unknown>);
        if (typeof res?.packJson === "string" && res.packJson) {
          exportedJson = res.packJson;
          exportedName = typeof res.packFilename === "string" ? res.packFilename : exportedName;
          setPackJson(exportedJson);
          setPackFilename(exportedName);
        }
      }
      if (!exportedJson) {
        setStatusMessage({ tone: "fail", text: copy.exportFailed });
        return;
      }
      triggerJsonDownload(exportedName, exportedJson);
      setStatusMessage({ tone: "good", text: copy.exportedPack(exportedName) });
    } catch {
      setStatusMessage({ tone: "fail", text: copy.exportFailed });
    }
  };

  return (
    <WorkbenchDialog label={copy.dialogTitle} close={onClose} className="wb-skill-distill-dialog">
      <div className="wb-skill-distill-body" data-testid="skill-distill-dialog">
        <div className="wb-skill-distill-head">
          <div>
            <h2>{copy.dialogTitle}</h2>
            <p className="wb-skill-distill-subtitle">{copy.dialogSubtitle}</p>
          </div>
          <WorkbenchIconButton label={copy.close} onClick={onClose}>
            <X size={15} aria-hidden="true" />
          </WorkbenchIconButton>
        </div>

        {loading ? (
          <p className="wb-empty" role="status">{copy.loading}</p>
        ) : (
          <>
            <div className="wb-skill-distill-metrics" data-testid="skill-distill-metrics">
              {rawTokens > 0 ? (
                <>
                  <span className="wb-skill-distill-chip" data-tone="accent" data-testid="skill-distill-ratio">
                    <Sparkles size={12} aria-hidden="true" />
                    {copy.compressionLabel(compressionRatio)}
                  </span>
                  <span className="wb-skill-distill-chip">{copy.tokensSummary(rawTokens, distilledTokens)}</span>
                </>
              ) : null}
              {prunedRetries > 0 ? (
                <span className="wb-skill-distill-chip">{copy.retriesPruned(prunedRetries)}</span>
              ) : null}
              {pitfalls.length > 0 ? (
                <span className="wb-skill-distill-chip">{copy.pitfallsCount(pitfalls.length)}</span>
              ) : null}
              <span
                className="wb-skill-distill-chip"
                data-tone={validation.valid ? "good" : "fail"}
                data-testid="skill-distill-validation"
              >
                {validation.valid ? <Check size={12} aria-hidden="true" /> : <TriangleAlert size={12} aria-hidden="true" />}
                {validation.checking
                  ? copy.validationChecking
                  : validation.valid
                    ? copy.validationPass
                    : copy.validationFail(validation.errors)}
              </span>
            </div>

            {emptyTrajectory ? (
              <p className="wb-skill-distill-hint">{copy.emptyHint}</p>
            ) : null}

            <div className="wb-skill-distill-grid">
              <div className="wb-skill-distill-field">
                <label htmlFor="wb-distill-slug">{copy.slugLabel}</label>
                <input
                  id="wb-distill-slug"
                  data-testid="skill-distill-slug"
                  data-mono="true"
                  value={slug}
                  onChange={(event) => handleSlugChange(event.currentTarget.value)}
                />
                <p className="wb-skill-distill-hint">{copy.slugHint}</p>
              </div>
              <div className="wb-skill-distill-field">
                <label htmlFor="wb-distill-title">{copy.titleLabel}</label>
                <input
                  id="wb-distill-title"
                  data-testid="skill-distill-title"
                  value={title}
                  onChange={(event) => setTitle(event.currentTarget.value)}
                />
              </div>
            </div>

            <div className="wb-skill-distill-scope-row">
              <span>{copy.scopeLabel}</span>
              <div className="wb-segmented" role="radiogroup" aria-label={copy.scopeLabel}>
                <button
                  type="button"
                  role="radio"
                  className="wb-segment"
                  aria-checked={scope === "project"}
                  onClick={() => setScope("project")}
                >
                  {copy.scopeProject}
                </button>
                <button
                  type="button"
                  role="radio"
                  className="wb-segment"
                  aria-checked={scope === "user"}
                  onClick={() => setScope("user")}
                >
                  {copy.scopeUser}
                </button>
              </div>
            </div>

            {pitfalls.length > 0 ? (
              <div className="wb-skill-distill-pitfalls" data-testid="skill-distill-pitfalls">
                <strong>{copy.pitfallsHeading}</strong>
                <ul>
                  {pitfalls.map((item, idx) => (
                    <li key={`${idx}-${item.symptom.slice(0, 24)}`}>
                      {item.symptom}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className="wb-skill-distill-field">
              <label htmlFor="wb-distill-markdown">{copy.markdownLabel}</label>
              <textarea
                id="wb-distill-markdown"
                className="wb-skill-distill-editor"
                data-testid="skill-distill-markdown"
                spellCheck={false}
                value={markdown}
                onChange={(event) => setMarkdown(event.currentTarget.value)}
              />
            </div>

            {statusMessage ? (
              <div className="wb-skill-distill-status" data-tone={statusMessage.tone} role="status" data-testid="skill-distill-status">
                {statusMessage.text}
              </div>
            ) : null}

            <div className="wb-skill-distill-footer">
              <button
                type="button"
                className="wb-btn"
                data-testid="skill-distill-export-btn"
                disabled={!validation.valid}
                onClick={() => void handleExportPack()}
              >
                <Download size={14} aria-hidden="true" />
                {copy.exportPack}
              </button>
              <div className="wb-skill-distill-footer-right">
                <button type="button" className="wb-btn" onClick={onClose}>
                  {copy.close}
                </button>
                <button
                  type="button"
                  className="wb-btn wb-btn--primary"
                  data-testid="skill-distill-save-btn"
                  disabled={!validation.valid || saving}
                  onClick={() => void handleSave()}
                >
                  {saving ? copy.saving : copy.saveSkill}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </WorkbenchDialog>
  );
}

export default SkillDistillDialog;
