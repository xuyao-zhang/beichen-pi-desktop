import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { DeferredModelPopover } from "../deferredUi";
import type { Locale, ModelInfo } from "../../types";
import { realModelId, thinkingLabel } from "./appHelpers";

export function ModelReasoningControl({
  models,
  activeModel,
  configuredModelId,
  thinkingOptions,
  thinkingLevel,
  locale,
  busy,
  onModel,
  onThinking,
  initialOpen = false,
  initialSubmenu,
  onConnect,
}: {
  models: ModelInfo[];
  activeModel?: ModelInfo;
  configuredModelId?: string;
  thinkingOptions: string[];
  thinkingLevel: string;
  locale: Locale;
  busy: boolean;
  onModel: (provider: string, modelId: string) => void;
  onThinking: (level: string) => void;
  initialOpen?: boolean;
  initialSubmenu?: "model" | "thinking";
  onConnect?: () => void;
}) {
  const namedModelId = realModelId(configuredModelId);
  const unset = !activeModel && !namedModelId;
  const connectOnly = !models.length && Boolean(onConnect);
  const [open, setOpen] = useState(initialOpen);
  const [submenu, setSubmenu] = useState<"model" | "thinking" | null>(initialSubmenu || null);
  const [keyboardOpened, setKeyboardOpened] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const modelName = activeModel?.name || namedModelId || (locale === "zh" ? "选择模型" : "Choose model");

  const closeAll = useCallback(() => {
    setOpen(false);
    setSubmenu(null);
    setKeyboardOpened(false);
  }, []);

  useEffect(() => {
    if (busy) closeAll();
  }, [busy, closeAll]);

  return (
    <div className={`model-reasoning-control ${open ? "open" : ""}`} ref={hostRef}>
      {open ? (
        <Suspense fallback={null}>
          <DeferredModelPopover
            hostRef={hostRef}
            pillRef={pillRef}
            models={models}
            activeModel={activeModel}
            modelName={modelName}
            connectOnly={connectOnly}
            thinkingOptions={thinkingOptions}
            thinkingLevel={thinkingLevel}
            locale={locale}
            busy={busy}
            submenu={submenu}
            setSubmenu={setSubmenu}
            closeAll={closeAll}
            keyboardOpened={keyboardOpened}
            onModel={onModel}
            onThinking={onThinking}
            onConnect={onConnect}
          />
        </Suspense>
      ) : null}
      <button
        ref={pillRef}
        type="button"
        className="model-summary-pill"
        aria-expanded={open}
        aria-haspopup="menu"
        disabled={busy}
        title={unset ? undefined : `${modelName} · ${locale === "zh" ? "推理强度" : "Reasoning"}: ${thinkingLabel(thinkingLevel, locale)}`}
        onClick={(event) => {
          setKeyboardOpened(!open && event.detail === 0);
          setOpen((value) => !value);
          setSubmenu(open ? null : unset && !connectOnly ? "model" : null);
        }}
      >
        <strong>{modelName}</strong>
        {unset || thinkingLevel === "off" ? null : <span>{thinkingLabel(thinkingLevel, locale)}</span>}
        <ChevronDown size={15} />
      </button>
    </div>
  );
}
