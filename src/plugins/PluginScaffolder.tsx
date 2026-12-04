import { useEffect, useRef, useState } from "react";
import { BookOpen, Check, CircleAlert, Palette, Plug, RotateCcw, Slash, Sparkles } from "lucide-react";
import type { Locale } from "../types.ts";
import { pluginApi } from "./usePlugins.ts";
import { pluginCopy } from "./pluginCopy.ts";

export interface PluginScaffolderProps {
  locale: Locale;
  onCreated?: (pluginId: string) => void;
  openSignal?: number;
}

type ValidationError = { pointer: string; message: string };

const KIND_ICONS: Record<PluginGalleryTemplate["kind"], typeof Palette> = {
  theme: Palette,
  command: Slash,
  skill: BookOpen,
  mcp: Plug,
};

function patchManifestJson(raw: string, patch: { id?: string; name?: string; description?: string }): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return raw;
    if (patch.id !== undefined) parsed.id = patch.id;
    if (patch.name !== undefined && patch.name.trim()) parsed.name = patch.name.trim();
    if (patch.description !== undefined && patch.description.trim()) parsed.description = patch.description.trim();
    return JSON.stringify(parsed, null, 2);
  } catch {
    return raw;
  }
}

function readField(raw: string, field: "id" | "name" | "description", locale: Locale): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const value = parsed?.[field];
    if (typeof value === "string") return value;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const map = value as { en?: string; zh?: string };
      return (locale === "zh" ? map.zh ?? map.en : map.en ?? map.zh) ?? "";
    }
    return "";
  } catch {
    return "";
  }
}

export default function PluginScaffolder({ locale, onCreated, openSignal }: PluginScaffolderProps) {
  const api = pluginApi();
  const copy = pluginCopy(locale).scaffolder;
  const zh = locale === "zh";
  const [templates, setTemplates] = useState<PluginGalleryTemplate[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [activeTemplate, setActiveTemplate] = useState<PluginGalleryTemplate | null>(null);
  const [pluginId, setPluginId] = useState("");
  const [pluginName, setPluginName] = useState("");
  const [pluginDescription, setPluginDescription] = useState("");
  const [manifestJson, setManifestJson] = useState("");
  const [validating, setValidating] = useState(false);
  const [valid, setValid] = useState(true);
  const [errors, setErrors] = useState<ValidationError[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const sectionRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!api?.gallery) return;
    let live = true;
    void api.gallery().then((items) => {
      if (!live || !Array.isArray(items)) return;
      setTemplates(items);
    }).catch(() => undefined);
    return () => { live = false; };
  }, [api]);

  const selectTemplate = (template: PluginGalleryTemplate) => {
    setActiveTemplate(template);
    setExpanded(true);
    setFeedback(null);
    setPluginId(readField(template.manifestTemplate, "id", locale));
    setPluginName(readField(template.manifestTemplate, "name", locale));
    setPluginDescription(readField(template.manifestTemplate, "description", locale));
    setManifestJson(template.manifestTemplate);
  };

  useEffect(() => {
    if (!openSignal) return;
    setExpanded(true);
    if (!activeTemplate && templates.length > 0) {
      selectTemplate(templates[0]);
    }
    sectionRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }, [openSignal, templates]);

  useEffect(() => {
    if (!expanded || !manifestJson.trim() || !api?.validateDraft) return;
    let live = true;
    setValidating(true);
    const timer = window.setTimeout(() => {
      void api.validateDraft!(manifestJson).then(
        (result) => {
          if (!live) return;
          setValid(Boolean(result?.valid));
          setErrors(Array.isArray(result?.errors) ? result.errors : []);
          setValidating(false);
        },
        () => {
          if (!live) return;
          setValidating(false);
        },
      );
    }, 180);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [api, expanded, manifestJson]);

  if (!api?.gallery || !api?.scaffold) return null;

  const submit = async () => {
    if (!activeTemplate || !api.scaffold || submitting || !valid) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const result = await api.scaffold({
        id: pluginId.trim(),
        name: pluginName.trim() || pluginId.trim(),
        description: pluginDescription.trim(),
        kind: activeTemplate.kind,
        manifestJson,
      });
      if (result?.ok && result.id) {
        setFeedback({ ok: true, text: copy.createdNotice(result.id) });
        onCreated?.(result.id);
      } else {
        setFeedback({ ok: false, text: result?.error || copy.unavailable });
      }
    } catch (error) {
      setFeedback({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section ref={sectionRef} className="pl-scaffolder" aria-label={copy.title} data-testid="plugin-scaffolder">
      <header className="pl-scaffolder-header">
        <div>
          <h3>{copy.title}</h3>
          <p>{copy.subtitle}</p>
        </div>
        {expanded ? (
          <button type="button" className="wb-btn wb-btn--ghost" onClick={() => setExpanded(false)}>
            {copy.closeButton}
          </button>
        ) : templates.length > 0 ? (
          <button
            type="button"
            className="wb-btn"
            data-testid="plugin-scaffolder-open"
            onClick={() => selectTemplate(activeTemplate ?? templates[0])}
          >
            <Sparkles size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{copy.openButton}</span>
          </button>
        ) : null}
      </header>

      <div className="pl-gallery-grid" role="list" aria-label={copy.title}>
        {templates.map((template) => {
          const Icon = KIND_ICONS[template.kind];
          const isSelected = activeTemplate?.id === template.id && expanded;
          const title = zh ? (template.nameZh ?? template.name) : template.name;
          const desc = zh ? (template.descriptionZh ?? template.description) : template.description;
          return (
            <button
              key={template.id}
              type="button"
              className="pl-template-card"
              aria-pressed={isSelected}
              data-template-id={template.id}
              onClick={() => selectTemplate(template)}
            >
              <div className="pl-template-card-top">
                <span className="pl-template-card-title">
                  <Icon size={15} strokeWidth={1.75} aria-hidden="true" />
                  <span>{title}</span>
                </span>
                <span className="wb-badge">{copy.kindLabels[template.kind]}</span>
              </div>
              <p className="pl-template-card-desc">{desc}</p>
            </button>
          );
        })}
      </div>

      {expanded && activeTemplate ? (
        <div className="pl-scaffold-editor" data-testid="plugin-scaffolder-editor">
          <div className="pl-scaffold-fields">
            <div className="pl-scaffold-field">
              <label htmlFor="pl-scaffold-id">{copy.fieldId}</label>
              <input
                id="pl-scaffold-id"
                className="pl-input"
                type="text"
                value={pluginId}
                data-testid="plugin-scaffold-id"
                onChange={(event) => {
                  const nextId = event.currentTarget.value;
                  setPluginId(nextId);
                  setManifestJson((prev) => patchManifestJson(prev, { id: nextId }));
                }}
              />
              <small>{copy.fieldIdHint}</small>
            </div>

            <div className="pl-scaffold-field">
              <label htmlFor="pl-scaffold-name">{copy.fieldName}</label>
              <input
                id="pl-scaffold-name"
                className="pl-input"
                type="text"
                value={pluginName}
                data-testid="plugin-scaffold-name"
                onChange={(event) => {
                  const nextName = event.currentTarget.value;
                  setPluginName(nextName);
                  setManifestJson((prev) => patchManifestJson(prev, { name: nextName }));
                }}
              />
            </div>

            <div className="pl-scaffold-field">
              <label htmlFor="pl-scaffold-desc">{copy.fieldDescription}</label>
              <input
                id="pl-scaffold-desc"
                className="pl-input"
                type="text"
                value={pluginDescription}
                onChange={(event) => {
                  const nextDesc = event.currentTarget.value;
                  setPluginDescription(nextDesc);
                  setManifestJson((prev) => patchManifestJson(prev, { description: nextDesc }));
                }}
              />
            </div>
          </div>

          <div className="pl-scaffold-manifest-head">
            <label htmlFor="pl-scaffold-json">{copy.manifestLabel}</label>
            {validating ? (
              <span className="wb-badge" role="status">{copy.validating}</span>
            ) : valid ? (
              <span className="wb-badge wb-badge--success" role="status" data-testid="plugin-draft-valid">
                <Check size={12} aria-hidden="true" />
                <span>{copy.validBadge}</span>
              </span>
            ) : (
              <span className="wb-badge wb-badge--error" role="status" data-testid="plugin-draft-invalid">
                <CircleAlert size={12} aria-hidden="true" />
                <span>{copy.invalidBadge(errors.length)}</span>
              </span>
            )}
          </div>

          <textarea
            id="pl-scaffold-json"
            className="pl-scaffold-json"
            spellCheck={false}
            data-testid="plugin-scaffold-json"
            value={manifestJson}
            onChange={(event) => setManifestJson(event.currentTarget.value)}
          />

          {!valid && errors.length > 0 ? (
            <ul className="pl-scaffold-errors" role="alert" data-testid="plugin-draft-errors">
              {errors.map((err, index) => (
                <li key={`${err.pointer}-${index}`}>
                  <CircleAlert size={14} className="is-fail" aria-hidden="true" />
                  <code className="pl-path">{err.pointer}</code>
                  <span>{err.message}</span>
                </li>
              ))}
            </ul>
          ) : null}

          <div className="pl-scaffold-actions">
            <div>
              {feedback ? (
                <p className={`pl-notice${feedback.ok ? "" : " is-fail"}`} role={feedback.ok ? "status" : "alert"}>
                  {feedback.text}
                </p>
              ) : null}
            </div>
            <div className="pl-scaffold-action-buttons">
              <button
                type="button"
                className="wb-btn"
                disabled={submitting}
                onClick={() => selectTemplate(activeTemplate)}
              >
                <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />
                <span>{copy.resetTemplate}</span>
              </button>
              <button
                type="button"
                className="wb-btn wb-btn--primary"
                disabled={submitting || validating || !valid || !pluginId.trim()}
                data-testid="plugin-scaffold-submit"
                onClick={() => void submit()}
              >
                <Sparkles size={14} strokeWidth={1.75} aria-hidden="true" />
                <span>{submitting ? copy.creating : copy.createAndInstall}</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
