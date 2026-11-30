import { useState } from "react";
import { PaneSelect } from "./design/MenuSelect";
import { WorkbenchDialog } from "./WorkbenchControls";
import type { WorkbenchText } from "./workbenchCopy";
import type { WorkbenchSession, WorkbenchSessionColor, WorkbenchSessionPatch } from "./types";

const SESSION_COLORS: WorkbenchSessionColor[] = ["clay", "olive", "ochre", "slate"];

/** The session name, color, pin and archive dialog. It opens on demand, so it loads on demand (entry bundle budget). */
export function WorkbenchSessionEditor({ session, text, close, save }: {
  session: WorkbenchSession;
  text: WorkbenchText;
  close: () => void;
  save: (patch: WorkbenchSessionPatch) => Promise<void>;
}) {
  const [title, setTitle] = useState(session.title);
  const [pinned, setPinned] = useState(session.pinned);
  const [archived, setArchived] = useState(session.archived);
  const [color, setColor] = useState<WorkbenchSessionColor | "">(session.color ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <WorkbenchDialog label={text.sessionOptions} close={close}>
      <form className="wb-session-editor" onSubmit={async (event) => {
        event.preventDefault();
        if (busy || !title.trim()) return;
        setBusy(true);
        setError("");
        try {
          await save({ title: title.trim(), pinned, archived, color: color || null });
          close();
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure));
          setBusy(false);
        }
      }}>
        <h2>{text.sessionOptions}</h2>
        <label>{text.sessionTitle}<input autoFocus required maxLength={180} value={title} onChange={(event) => setTitle(event.currentTarget.value)} /></label>
        <label>{text.sessionColor}<PaneSelect label={text.sessionColor} value={color} onChange={(next) => setColor(next as WorkbenchSessionColor | "")}>
          <option value="">{text.none}</option>
          {SESSION_COLORS.map((value) => <option key={value} value={value}>{text[value]}</option>)}
        </PaneSelect></label>
        <label className="wb-check"><input type="checkbox" checked={pinned} onChange={(event) => setPinned(event.currentTarget.checked)} />{text.pin}</label>
        <label className="wb-check"><input type="checkbox" checked={archived} onChange={(event) => setArchived(event.currentTarget.checked)} />{text.archive}</label>
        {error ? <p className="wb-error" role="alert">{error}</p> : null}
        <div className="wb-modal-actions">
          <button type="button" className="wb-btn" onClick={close}>{text.cancel}</button>
          <button type="submit" className="wb-btn wb-btn--primary" disabled={busy || !title.trim()}>{text.save}</button>
        </div>
      </form>
    </WorkbenchDialog>
  );
}
