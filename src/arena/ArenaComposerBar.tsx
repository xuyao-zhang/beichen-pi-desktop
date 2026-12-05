import { Play, Square } from "lucide-react";
import { PaneSelect } from "../design/MenuSelect";
import type { Locale } from "../types";
import { arenaCopy, type ArenaModelOption } from "./arenaCopy";
import "./arena.css";

export interface ArenaComposerBarProps {
  open: boolean;
  locale: Locale;
  onClose: () => void;
  /** Only rendered when embedded inside ArenaTurnView so sibling mounting never duplicates overlays. */
  embedded?: boolean;
  models?: ArenaModelOption[];
  leftKey?: string;
  rightKey?: string;
  prompt?: string;
  running?: boolean;
  airGapped?: boolean;
  error?: string | null;
  onLeftChange?: (key: string) => void;
  onRightChange?: (key: string) => void;
  onPromptChange?: (text: string) => void;
  onStart?: () => void;
  onCancel?: () => void;
}

export function ArenaComposerBar({
  open,
  locale,
  embedded = false,
  models = [],
  leftKey = "",
  rightKey = "",
  prompt = "",
  running = false,
  airGapped = false,
  error = null,
  onLeftChange,
  onRightChange,
  onPromptChange,
  onStart,
  onCancel,
}: ArenaComposerBarProps) {
  if (!open || !embedded) return null;

  const copy = arenaCopy(locale);

  const optionLabel = (option: ArenaModelOption) => {
    const tag = option.runtimeKind === "local" ? copy.localTag : copy.cloudTag;
    return `${tag} · ${option.label}`;
  };

  return (
    <div className="wb-arena-composer" data-arena-composer="true">
      <div className="wb-arena-selectors">
        <div className="wb-arena-slot-picker" data-arena-select="left">
          <span className="wb-arena-slot-label">{copy.modelA}</span>
          <PaneSelect
            className="wb-arena-select"
            label={copy.modelA}
            field="arena-left"
            value={leftKey}
            disabled={running || models.length === 0}
            onChange={(value) => onLeftChange?.(value)}
          >
            {models.length === 0 ? (
              <option value="">{copy.noModelsHint}</option>
            ) : (
              models.map((opt) => (
                <option
                  key={opt.key}
                  value={opt.key}
                  disabled={airGapped && opt.runtimeKind !== "local"}
                >
                  {optionLabel(opt)}
                </option>
              ))
            )}
          </PaneSelect>
        </div>

        <span className="wb-arena-vs" aria-hidden="true">vs</span>

        <div className="wb-arena-slot-picker" data-arena-select="right">
          <span className="wb-arena-slot-label">{copy.modelB}</span>
          <PaneSelect
            className="wb-arena-select"
            label={copy.modelB}
            field="arena-right"
            value={rightKey}
            disabled={running || models.length === 0}
            onChange={(value) => onRightChange?.(value)}
          >
            {models.length === 0 ? (
              <option value="">{copy.noModelsHint}</option>
            ) : (
              models.map((opt) => (
                <option
                  key={opt.key}
                  value={opt.key}
                  disabled={airGapped && opt.runtimeKind !== "local"}
                >
                  {optionLabel(opt)}
                </option>
              ))
            )}
          </PaneSelect>
        </div>
      </div>

      <div className="wb-arena-prompt-row">
        <input
          type="text"
          className="wb-arena-prompt-input"
          data-arena-prompt-input="true"
          placeholder={copy.promptPlaceholder}
          value={prompt}
          disabled={running}
          onChange={(event) => onPromptChange?.(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter" && !running && prompt.trim()) {
              event.preventDefault();
              onStart?.();
            }
          }}
        />
        {running ? (
          <button
            type="button"
            className="wb-btn wb-btn--lg wb-btn--danger"
            data-arena-stop="true"
            onClick={onCancel}
          >
            <Square size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{copy.stopCompare}</span>
          </button>
        ) : (
          <button
            type="button"
            className="wb-btn wb-btn--lg wb-btn--primary"
            data-arena-start="true"
            disabled={!prompt.trim() || !leftKey || !rightKey}
            onClick={onStart}
          >
            <Play size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{copy.startCompare}</span>
          </button>
        )}
      </div>

      {airGapped ? <p className="wb-arena-notice">{copy.airGapHint}</p> : null}
      {error ? <p className="wb-arena-error" role="alert">{error}</p> : null}
    </div>
  );
}

export default ArenaComposerBar;
