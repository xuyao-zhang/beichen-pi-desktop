import { createContext, useContext, useId, type ReactNode } from "react";
import type { Locale } from "../../types.ts";
import { copyOf, settingEntry } from "../catalog.ts";

/** The label and description ids of the row a control sits in, so the control is named by the row's text. */
interface RowIds { labelId?: string; descriptionId?: string }
const RowContext = createContext<RowIds>({});
export const useRowIds = () => useContext(RowContext);

/**
 * One setting: label (13/600) and description (12, meta) on the left, the control on the right. The copy comes
 * from the catalog (src/settings/catalog.ts), so the row and search always agree. `stack` puts a wide control
 * (gallery, editor) under the text instead of beside it.
 */
export function SettingRow({ id, locale, children, stack, description, aside, disabled, label, hideLabel }: {
  id: string;
  locale: Locale;
  /** Replaces the catalog label (rows generated from another table, such as shortcuts). */
  label?: string;
  /** Keeps the label for assistive technology only (a gallery under a section title that says the same). */
  hideLabel?: boolean;
  children?: ReactNode;
  stack?: boolean;
  /** Replaces the catalog description (for a live value such as a folder path). */
  description?: ReactNode;
  /** Small text under the description (a warning, a status). */
  aside?: ReactNode;
  disabled?: boolean;
}) {
  const entry = settingEntry(id);
  const labelId = useId();
  const descriptionId = useId();
  const text = description ?? copyOf(entry?.description, locale);
  return (
    <div className={`wb-row wb-setting-row${stack ? " is-stacked" : ""}`} data-setting={id} data-disabled={disabled ? "true" : undefined}>
      <div className={`wb-row-text wb-setting-text${hideLabel ? " wb-visually-hidden" : ""}`}>
        <div className="wb-row-title wb-setting-label" id={labelId}>{label ?? (copyOf(entry?.label, locale) || id)}</div>
        {text ? <div className="wb-row-meta wb-setting-description" id={descriptionId}>{text}</div> : null}
        {aside ? <div className="wb-setting-aside">{aside}</div> : null}
      </div>
      {children ? (
        <div className="wb-row-control wb-setting-control">
          <RowContext.Provider value={{ labelId, descriptionId: text ? descriptionId : undefined }}>{children}</RowContext.Provider>
        </div>
      ) : null}
    </div>
  );
}

/** A titled group of rows: a 16 px section title, then the rows on one surface separated by hairlines. */
export function SettingSection({ title, description, children, id }: { title: string; description?: string; children: ReactNode; id?: string }) {
  const headingId = useId();
  return (
    <section className="wb-setting-section" aria-labelledby={headingId} data-section={id}>
      <h3 id={headingId}>{title}</h3>
      {description ? <p className="wb-setting-section-description">{description}</p> : null}
      <div className="wb-setting-group">{children}</div>
    </section>
  );
}

/** Content that is not a row (an embedded panel) but still belongs to a group and to search. */
export function SettingBlock({ id, children }: { id: string; children: ReactNode }) {
  return <div className="wb-setting-block" data-setting={id}>{children}</div>;
}
