import { ChevronDown } from "lucide-react";
import { ShellMenuButton } from "../shell/ShellMenu";

export interface MenuSelectOption { value: string; label: string; detail?: string }

/**
 * The select of the control kit: a field-looking button that opens the one menu (radio rows, the current one ticked).
 * It replaces the native <select>, whose popup cannot follow the theme. `label` names the control for assistive
 * technology and for the menu; `data-value` on the button carries the current value for tests.
 */
export function MenuSelect({ label, value, options, onChange, disabled, className = "", id, field }: {
  label: string;
  value: string;
  options: readonly MenuSelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
  id?: string;
  /** A stable name for the control (data-field), so tests and scripts can find it without its label. */
  field?: string;
}) {
  const current = options.find((option) => option.value === value) ?? options[0];
  return <ShellMenuButton label={label} title={label} className={`wb-select ${className}`} disabled={disabled} menuClassName="wb-select-menu"
    buttonProps={{ "data-value": value, id, "data-field": field }}
    items={() => options.map((option) => ({ id: `option:${option.value}`, label: option.label, detail: option.detail,
      checked: option.value === value, radio: true, onSelect: () => onChange(option.value) }))}>
    <span className="wb-select-value">{current?.label ?? ""}</span>
    <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
  </ShellMenuButton>;
}
