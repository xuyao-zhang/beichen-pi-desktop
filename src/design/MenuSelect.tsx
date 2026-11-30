import { ChevronDown } from "lucide-react";
import { Children, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import { ShellMenuButton } from "../shell/ShellMenu";

export interface MenuSelectOption { value: string; label: string; detail?: string; disabled?: boolean }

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
  return <ShellMenuButton label={label} valueLabel={current?.label} title={label} className={`wb-select ${className}`} disabled={disabled} menuClassName="wb-select-menu"
    buttonProps={{ "data-value": value, id, "data-field": field }}
    items={() => options.map((option) => ({ id: `option:${option.value}`, label: option.label, detail: option.detail,
      checked: option.value === value, radio: true, disabled: option.disabled, onSelect: () => onChange(option.value) }))}>
    <span className="wb-select-value">{current?.label ?? ""}</span>
    <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
  </ShellMenuButton>;
}

function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children);
  return "";
}

function collect(children: ReactNode, into: MenuSelectOption[]) {
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    const element = child as ReactElement<{ value?: string | number; disabled?: boolean; children?: ReactNode }>;
    if (element.type === Fragment) { collect(element.props.children, into); return; }
    if (element.type !== "option") return;
    const label = textOf(element.props.children).replace(/\s+/g, " ").trim();
    into.push({ value: String(element.props.value ?? label), label, disabled: element.props.disabled });
  });
}

/**
 * The pane select: the same <option> children a native select takes, rendered as the control kit's MenuSelect so every
 * pane has one look and one keyboard model (Enter or Arrow opens the menu, arrows move, Enter chooses, Esc closes).
 * onChange gets the chosen value, not an event. `label` names the control for assistive technology.
 */
export function PaneSelect({ label, value, onChange, disabled, className, id, field, children }: {
  label: string;
  value: string | number;
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
  id?: string;
  field?: string;
  children?: ReactNode;
}) {
  const options: MenuSelectOption[] = [];
  collect(children, options);
  return <MenuSelect label={label} value={String(value)} options={options} onChange={onChange} disabled={disabled} className={className} id={id} field={field} />;
}
