import { useRef, type KeyboardEvent } from "react";
import { useRowIds } from "./SettingRow.tsx";
import type { Option } from "./Select.tsx";

/**
 * A segmented control as a radio group: one tab stop, arrow keys move and choose (roving tabindex), Home/End
 * jump to the ends, as the WAI-ARIA radio group pattern describes.
 */
export function Segmented<T extends string>({ value, options, onChange, disabled, label }: {
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  label?: string;
}) {
  const { labelId, descriptionId } = useRowIds();
  const group = useRef<HTMLDivElement>(null);
  const found = options.findIndex((option) => option.value === value);
  const index = Math.max(0, found);
  const move = (event: KeyboardEvent) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    const target = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : step ? (index + step + options.length) % options.length : -1;
    if (target < 0) return;
    event.preventDefault();
    onChange(options[target].value);
    group.current?.querySelectorAll<HTMLButtonElement>("[role=radio]")[target]?.focus();
  };
  return (
    <div ref={group} className="wb-segmented" role="radiogroup" aria-labelledby={label ? undefined : labelId} aria-label={label}
      aria-describedby={descriptionId} aria-disabled={disabled || undefined} onKeyDown={disabled ? undefined : move}>
      {options.map((option, position) => {
        const checked = position === found;
        return (
          <button key={option.value} type="button" role="radio" aria-checked={checked} tabIndex={position === index ? 0 : -1} disabled={disabled}
            className={checked ? "is-checked" : undefined} onClick={() => onChange(option.value)}>
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
