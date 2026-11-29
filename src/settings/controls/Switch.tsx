import { useRowIds } from "./SettingRow.tsx";
import "./switchState.css";

/**
 * An on/off switch (role=switch, aria-checked). Space and Enter toggle it, as for any button.
 * The state is never colour alone: on is a filled track with a ✓ on the thumb, off is an outline track.
 */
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
      <span className="wb-switch-thumb" aria-hidden="true">
        <svg viewBox="0 0 12 12" width="10" height="10" focusable="false"><path d="M2.5 6.4 5 8.8l4.5-5" /></svg>
      </span>
    </button>
  );
}
