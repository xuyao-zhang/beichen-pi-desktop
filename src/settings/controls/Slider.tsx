import type { CSSProperties } from "react";
import { useRowIds } from "./SettingRow.tsx";

/** A range slider with its value beside it. Arrow keys, PageUp/PageDown and Home/End work natively. */
export function Slider({ value, min, max, step = 1, unit = "px", onChange, disabled }: {
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (value: number) => void;
  disabled?: boolean;
}) {
  const { labelId, descriptionId } = useRowIds();
  const percent = ((value - min) / (max - min)) * 100;
  return (
    <span className="wb-slider">
      <input type="range" min={min} max={max} step={step} value={value} disabled={disabled}
        aria-labelledby={labelId} aria-describedby={descriptionId} aria-valuetext={`${value} ${unit}`}
        style={{ "--wb-slider-fill": `${percent}%` } as CSSProperties}
        onChange={(event) => onChange(Number(event.currentTarget.value))} />
      <output className="wb-slider-value" aria-hidden="true">{value}<small>{unit}</small></output>
    </span>
  );
}
