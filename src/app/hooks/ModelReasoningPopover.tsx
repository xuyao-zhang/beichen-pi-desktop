import { useEffect, type KeyboardEvent, type RefObject } from "react";
import { Check, ChevronRight, Plug } from "lucide-react";
import type { Locale, ModelInfo } from "../../types";
import { CONNECT_MODEL, modelOptionValue, thinkingLabel } from "./appHelpers";

export function ModelReasoningPopover({
  hostRef,
  pillRef,
  models,
  activeModel,
  modelName,
  connectOnly,
  thinkingOptions,
  thinkingLevel,
  locale,
  busy,
  submenu,
  setSubmenu,
  closeAll,
  keyboardOpened,
  onModel,
  onThinking,
  onConnect,
}: {
  hostRef: RefObject<HTMLDivElement | null>;
  pillRef: RefObject<HTMLButtonElement | null>;
  models: ModelInfo[];
  activeModel?: ModelInfo;
  modelName: string;
  connectOnly: boolean;
  thinkingOptions: string[];
  thinkingLevel: string;
  locale: Locale;
  busy: boolean;
  submenu: "model" | "thinking" | null;
  setSubmenu: (next: "model" | "thinking" | null | ((current: "model" | "thinking" | null) => "model" | "thinking" | null)) => void;
  closeAll: () => void;
  keyboardOpened: boolean;
  onModel: (provider: string, modelId: string) => void;
  onThinking: (level: string) => void;
  onConnect?: () => void;
}) {
  const focusIn = (selector: string) => requestAnimationFrame(() => {
    const items = [...(hostRef.current?.querySelectorAll<HTMLButtonElement>(selector) ?? [])].filter((item) => !item.disabled);
    (items.find((item) => item.getAttribute("aria-selected") === "true") ?? items[0])?.focus();
  });

  useEffect(() => {
    if (keyboardOpened) focusIn(".model-config-row, [data-action=connect-model]");
  }, [keyboardOpened]);

  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (!hostRef.current?.contains(event.target as Node)) closeAll();
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      const inside = hostRef.current?.contains(document.activeElement);
      if (submenu) {
        const row = submenu === "thinking" ? 1 : 0;
        setSubmenu(null);
        if (inside) requestAnimationFrame(() => hostRef.current?.querySelectorAll<HTMLButtonElement>(".model-config-row")[row]?.focus());
      } else {
        closeAll();
        if (inside) pillRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [closeAll, hostRef, pillRef, setSubmenu, submenu]);

  const menuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const inSubmenu = Boolean(target.closest(".model-submenu"));
    const column = [...(target.closest(inSubmenu ? ".model-submenu" : ".model-reasoning-popover")
      ?.querySelectorAll<HTMLButtonElement>(inSubmenu ? "[role=option]:not(:disabled)" : ".model-config-row") ?? [])];
    const index = column.indexOf(target as HTMLButtonElement);
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && column.length) {
      event.preventDefault();
      column[(index + column.length + (event.key === "ArrowDown" ? 1 : -1)) % column.length]?.focus();
    } else if (event.key.startsWith("ArrowL") !== event.key.startsWith("ArrowR") && !inSubmenu && target.classList.contains("model-config-row")) {
      event.preventDefault();
      const next = index === 0 ? "model" : "thinking";
      setSubmenu(next);
      focusIn(next === "model" ? ".model-list-submenu [role=option]" : ".thinking-list-submenu [role=option]");
    } else if (event.key.startsWith("ArrowL") !== event.key.startsWith("ArrowR") && inSubmenu) {
      event.preventDefault();
      const row = submenu === "thinking" ? 1 : 0;
      setSubmenu(null);
      requestAnimationFrame(() => hostRef.current?.querySelectorAll<HTMLButtonElement>(".model-config-row")[row]?.focus());
    }
  };

  return (
    <div className="model-reasoning-popover" onKeyDown={menuKey}>
      {connectOnly ? (
        <button type="button" className="model-connect-row" data-action="connect-model"
          onClick={() => { closeAll(); onConnect?.(); }}>
          <Plug size={16} aria-hidden="true" />{CONNECT_MODEL[locale]}
        </button>
      ) : null}
      {!connectOnly ? <button
        type="button"
        className={`model-config-row ${submenu === "model" ? "emphasized" : ""}`}
        aria-expanded={submenu === "model"}
        onPointerEnter={() => setSubmenu("model")}
        onClick={() => setSubmenu((value) => value === "model" ? null : "model")}
      >
        <span>{locale === "zh" ? "模型" : "Model"}</span>
        <strong>{modelName}</strong>
        <ChevronRight size={16} />
      </button> : null}
      {!connectOnly ? <button
        type="button"
        className={`model-config-row ${submenu === "thinking" ? "emphasized" : ""}`}
        aria-expanded={submenu === "thinking"}
        onPointerEnter={() => setSubmenu("thinking")}
        onClick={() => setSubmenu((value) => value === "thinking" ? null : "thinking")}
      >
        <span>{locale === "zh" ? "推理强度" : "Reasoning"}</span>
        <strong>{thinkingLabel(thinkingLevel, locale)}</strong>
        <ChevronRight size={16} />
      </button> : null}
      {!connectOnly && submenu === "model" ? (
        <div className="model-submenu model-list-submenu" role="listbox" aria-label={locale === "zh" ? "选择模型" : "Choose model"}>
          <header>{locale === "zh" ? "模型" : "Model"}</header>
          <div>
            {models.map((model) => {
              const active = activeModel?.provider === model.provider && activeModel.id === model.id;
              return (
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={active ? "active" : ""}
                  key={modelOptionValue(model)}
                  disabled={busy}
                  onClick={() => onModel(model.provider, model.id)}
                >
                  <span><strong>{model.name}</strong><small>{model.provider}</small></span>
                  {active ? <Check size={17} /> : null}
                </button>
              );
            })}
            {!models.length ? <p>{locale === "zh" ? "没有可用模型" : "No available models"}</p> : null}
          </div>
        </div>
      ) : null}
      {!connectOnly && submenu === "thinking" ? (
        <div className="model-submenu thinking-list-submenu" role="listbox" aria-label={locale === "zh" ? "选择推理强度" : "Choose reasoning level"}>
          <header>{locale === "zh" ? "推理强度" : "Reasoning"}</header>
          <div>
            {thinkingOptions.map((level) => {
              const active = level === thinkingLevel;
              return (
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={active ? "active" : ""}
                  key={level}
                  disabled={busy}
                  onClick={() => onThinking(level)}
                >
                  <span>
                    <strong>{thinkingLabel(level, locale)}</strong>
                    {level === "max" ? <small>{locale === "zh" ? "模型支持的最高档" : "Highest supported level"}</small> : null}
                  </span>
                  {active ? <Check size={17} /> : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
