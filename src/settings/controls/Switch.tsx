import { useRowIds } from "./SettingRow.tsx";

/** An on/off switch (role=switch, aria-checked). Space and Enter toggle it, as for any button. */
export function Switch({ checked, onChange, disabled, label }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** Only when the switch is not inside a SettingRow. */
  label?: string;
}) {
  const { labelId, descriptionId } = useRowIds();
  return (
    <button type="button" role="switch" className="wb-switch" aria-checked={checked} disabled={disabled}
      aria-labelledby={label ? undefined : labelId} aria-label={label} aria-describedby={descriptionId}
      onClick={() => onChange(!checked)}>
      <span className="wb-switch-thumb" aria-hidden="true" />
    </button>
  );
}
