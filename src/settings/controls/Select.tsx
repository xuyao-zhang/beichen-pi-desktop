import { ChevronDown } from "lucide-react";
import { useRowIds } from "./SettingRow.tsx";

export interface Option<T extends string | number> { value: T; label: string; group?: string }

/** A native select styled to the row: the system list is keyboard and screen-reader complete. */
export function Select<T extends string | number>({ value, options, onChange, disabled, label, className }: {
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  label?: string;
  className?: string;
}) {
  const { labelId, descriptionId } = useRowIds();
  const groups = [...new Set(options.map((option) => option.group ?? ""))];
  const render = (option: Option<T>) => <option key={String(option.value)} value={String(option.value)}>{option.label}</option>;
  return (
    <span className={`wb-native-select${className ? ` ${className}` : ""}`}>
      <select value={String(value)} disabled={disabled} aria-labelledby={label ? undefined : labelId} aria-label={label}
        aria-describedby={descriptionId}
        onChange={(event) => {
          const picked = options.find((option) => String(option.value) === event.currentTarget.value);
          if (picked) onChange(picked.value);
        }}>
        {groups.length > 1
          ? groups.map((group) => <optgroup key={group} label={group}>{options.filter((option) => (option.group ?? "") === group).map(render)}</optgroup>)
          : options.map(render)}
      </select>
      <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
    </span>
  );
}
