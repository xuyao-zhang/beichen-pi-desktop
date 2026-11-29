import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FolderLock, Globe, ListChecks, ShieldCheck, X } from "lucide-react";
import type { Locale } from "./types";
import type { WorkbenchEffectiveRules } from "./permissionTypes";
import { describePermissionError, permissionCopy } from "./permissionCopy";
import { permissionDetailsCopy } from "./permissionDetailsCopy";

type Load = () => Promise<WorkbenchEffectiveRules>;

/** One read-only row per independent setting; each names where it comes from. */
function Row({ title, source, icon, children }: { title: string; source?: string; icon: ReactNode; children: ReactNode }) {
  return (
    <section className="wb-rules-row" aria-label={title}>
      <h3>{icon}<span>{title}</span></h3>
      <div className="wb-rules-row-body">{children}</div>
      {source ? <small className="wb-rules-source">{source}</small> : null}
    </section>
  );
}

export function WorkbenchEffectiveRulesDialog({ locale, load, onClose }: { locale: Locale; load: Load; onClose: () => void }) {
  const text = permissionCopy[locale];
  const copy = permissionDetailsCopy[locale].rules;
  const titleId = useId();
  const subtitleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const [rules, setRules] = useState<WorkbenchEffectiveRules | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const read = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setRules(await load());
    } catch (failure) {
      setError(describePermissionError(failure, locale) || copy.failed);
    } finally {
      setLoading(false);
    }
  }, [copy.failed, load, locale]);

  useEffect(() => { void read(); }, [read]);
  useEffect(() => { dialog.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus({ preventScroll: true }); }, []);

  // A modal dialog: Esc closes, Tab stays inside.
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = [...(dialog.current?.querySelectorAll<HTMLElement>("button, [tabindex='0']") ?? [])].filter((node) => !node.hasAttribute("disabled"));
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable.at(-1)!;
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };
  const source = (value: string) => copy.from(copy.source[value] ?? value);

  // Portaled to the workbench shell (which holds the theme tokens): the composer's backdrop filter would
  // otherwise contain a fixed dialog.
  return createPortal(
    <div className="wb-rules-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialog} className="wb-rules-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={subtitleId}
        aria-busy={loading} onKeyDown={onKeyDown}>
        <header>
          <div>
            <h2 id={titleId}>{copy.title}</h2>
            <p id={subtitleId}>{copy.subtitle}</p>
          </div>
          <button type="button" className="wb-icon-btn wb-rules-close" aria-label={copy.close} title={copy.close} data-autofocus onClick={onClose}>
            <X size={15} aria-hidden="true" />
          </button>
        </header>
        <div className="wb-rules-content" tabIndex={0} role="region" aria-label={copy.title}>
          {loading && !rules ? <p className="wb-rules-status" role="status">{copy.loading}</p> : null}
          {error ? <div className="wb-rules-status" role="alert">
            <p>{error}</p>
            <button className="wb-btn" type="button" onClick={() => void read()}>{copy.retry}</button>
          </div> : null}
          {rules ? <>
            <Row title={copy.modeRow} source={source(rules.mode.source)} icon={<ShieldCheck size={14} aria-hidden="true" />}>
              <p><strong data-rule="mode">{text[rules.mode.value]}</strong> · {text.modeHint[rules.mode.value]}</p>
            </Row>
            {rules.actions.length ? (
              <Row title={copy.actionsRow} icon={<ListChecks size={14} aria-hidden="true" />}>
                <dl className="wb-rules-actions">
                  {rules.actions.map((item) => <div key={item.action} data-action={item.action} data-decision={item.decision}>
                    <dt>{copy.actions[item.action] ?? item.action}</dt>
                    <dd>{copy.decisions[item.decision]}</dd>
                  </div>)}
                </dl>
              </Row>
            ) : null}
            <Row title={copy.rulesRow} source={source(rules.rules.source)} icon={<ListChecks size={14} aria-hidden="true" />}>
              {(["deny", "ask", "allow"] as const).some((effect) => rules.rules[effect].length) ? (
                <ul className="wb-rules-list">
                  {(["deny", "ask", "allow"] as const).flatMap((effect) => rules.rules[effect].map((rule) =>
                    <li key={effect + rule} data-effect={effect}><strong>{copy.effects[effect]}</strong> <code>{rule}</code></li>))}
                </ul>
              ) : <p>{copy.noRules}</p>}
            </Row>
            <Row title={copy.protectedRow} source={source(rules.protected.source)} icon={<FolderLock size={14} aria-hidden="true" />}>
              <p>{copy.protectedIntro(rules.protected.planBehavior)} {copy.git}</p>
              <ul className="wb-rules-protected">
                {rules.protected.categories.map((category) => <li key={category.reason} data-reason={category.reason}>
                  <strong>{copy.reasons[category.reason] ?? category.reason}</strong>
                  <code>{[...category.names, ...(category.directories ?? [])].join("  ")}</code>
                  {category.except?.length ? <small>{copy.except(category.except.join(", "))}</small> : null}
                </li>)}
              </ul>
            </Row>
            <Row title={copy.networkRow} source={source(rules.network.source)} icon={<Globe size={14} aria-hidden="true" />}>
              <p data-rule="network" data-policy={rules.network.policy}>{copy.network[rules.network.policy]}</p>
              {rules.network.granted === "internet-client" && rules.network.policy === "blocked" ? <p>{copy.networkGrantedUnavailable}</p> : null}
            </Row>
            <Row title={copy.trustRow} source={source(rules.trust.source)} icon={<ShieldCheck size={14} aria-hidden="true" />}>
              <p data-rule="trust" data-state={rules.trust.state}>{copy.trust[rules.trust.state]}</p>
              {rules.trust.resources.length ? <p>{copy.trustNever}</p> : null}
            </Row>
            <Row title={copy.sandboxRow} source={source(rules.sandbox.source)} icon={<FolderLock size={14} aria-hidden="true" />}>
              <p data-rule="sandbox" data-available={rules.sandbox.available}>{copy.sandbox[rules.sandbox.available ? "available" : "unavailable"]}</p>
              <dl className="wb-rules-sandbox">
                {rules.sandbox.writable.length ? <div><dt>{copy.writable}</dt><dd><code>{rules.sandbox.writable.join("\n")}</code></dd></div> : null}
                <div><dt>{copy.environment}</dt><dd>{copy.inherit[rules.sandbox.inherit] ?? rules.sandbox.inherit}</dd></div>
                <div><dt>{copy.toolchains}</dt><dd>{rules.sandbox.toolchains.length
                  ? <code>{rules.sandbox.toolchains.map((item) => `${item.tools.join(", ")} — ${item.directory}`).join("\n")}</code>
                  : copy.noToolchains}</dd></div>
              </dl>
            </Row>
          </> : null}
        </div>
      </div>
    </div>,
    document.querySelector(".workbench-shell") ?? document.body,
  );
}
