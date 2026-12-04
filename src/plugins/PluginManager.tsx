import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PaneSelect } from "../design/MenuSelect";
import { createPortal } from "react-dom";
import {
  BookOpen, Check, ChevronRight, CircleAlert, Copy, Cpu, FileText, FolderOpen, Keyboard, MoreHorizontal, Palette, Plug, Puzzle, RefreshCw,
  Search, Settings2, ShieldAlert, Slash, Trash2, TriangleAlert, X,
} from "lucide-react";
import type { Locale } from "../types.ts";
import { usePreference } from "../settings/usePreferences.ts";
import { pluginApi, publishPluginSnapshot, usePluginSnapshotState } from "./usePlugins.ts";
import { resolvePluginKeybindings } from "./pluginCommands.ts";
import { localizeSnapshot } from "./localize.ts";
import { capabilitySentence, inventoryKindLabel, pluginCopy, pluginErrorText, type PluginCopy } from "./pluginCopy.ts";
import type {
  PluginApi, PluginCapability, PluginContributionCounts, PluginDowngrade, PluginExecutable, PluginInventoryItem, PluginSettingContribution,
  PluginSnapshot, PluginSummary,
} from "./pluginTypes.ts";
import { Switch } from "../settings/controls/Switch.tsx";
import "../settings/settings.css";
import "./plugins.css";
import { Keycaps } from "../design/Keycaps.tsx";
import { EmptyState } from "../design/EmptyState.tsx";

const PluginScaffolder = lazy(() => import("./PluginScaffolder"));

type Filter = "all" | "enabled" | "builtin" | "user" | "project";
type Disclosure = { plugin: PluginSummary; manifestSha256: string; filesSha256?: string; capabilities: PluginCapability[]; executables: PluginExecutable[] };

const BADGE_ORDER: (keyof PluginContributionCounts)[] = ["extensions", "mcpServers", "themes", "commands", "skills", "promptTemplates", "keybindings", "settings"];
const EXECUTABLE_BADGES = new Set<keyof PluginContributionCounts>(["extensions", "mcpServers"]);

/** Plugin manager (docs/REDESIGN_SPEC.md §6.5): list, details, approval disclosure. Rendered in Customize › Plugins. */
export default function PluginManager(props: { locale: Locale; /** Customize page header slot for the install / more actions. */ actionsSlot?: HTMLElement | null }) {
  const copy = pluginCopy(props.locale);
  const api = pluginApi();
  const { snapshot: live, loaded: liveLoaded } = usePluginSnapshotState();
  const [current, setSnapshot] = useState<PluginSnapshot>(live);
  // Host replies carry { en, zh } text maps; resolving is idempotent, so live and direct replies render the same.
  const snapshot = useMemo(() => localizeSnapshot(current, props.locale), [current, props.locale]);
  const [loaded, setLoaded] = useState(liveLoaded);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "info" | "fail"; text: string } | null>(null);
  // The toast keeps what happened, not its words, so it is written in the language the window has when it renders.
  const [toast, setToast] = useState<{ installed: string } | null>(null);
  // The toast is centered on the page it refers to (the canvas), not on the window: the sidebar takes the left 248 px or more.
  const managerRef = useRef<HTMLElement>(null);
  const [toastBox, setToastBox] = useState<{ left: number; right: number } | null>(null);
  useLayoutEffect(() => {
    const box = toast ? managerRef.current?.getBoundingClientRect() : undefined;
    setToastBox(box ? { left: Math.max(0, box.left), right: Math.max(0, window.innerWidth - box.right) } : null);
  }, [toast]);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(timer);
  }, [toast]);
  const [disclosure, setDisclosure] = useState<Disclosure | null>(null);
  const [uninstalling, setUninstalling] = useState<PluginSummary | null>(null);
  const [downgrade, setDowngrade] = useState<PluginDowngrade | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [scaffoldOpenSignal, setScaffoldOpenSignal] = useState(0);

  useEffect(() => {
    try {
      const pending = window.sessionStorage.getItem("beichen.ambient.pendingPluginId");
      if (pending) {
        window.sessionStorage.removeItem("beichen.ambient.pendingPluginId");
        setSelectedId(pending);
      }
    } catch {
      // Ignore storage unavailability.
    }
    const onSelectPlugin = (event: Event) => {
      const pluginId = (event as CustomEvent<{ pluginId?: string }>).detail?.pluginId;
      if (pluginId) setSelectedId(pluginId);
    };
    window.addEventListener("beichen:select-plugin", onSelectPlugin);
    return () => window.removeEventListener("beichen:select-plugin", onSelectPlugin);
  }, []);

  useEffect(() => { setSnapshot(live); if (liveLoaded) setLoaded(true); }, [live, liveLoaded]);
  useEffect(() => {
    if (!api || liveLoaded) return;
    let mounted = true;
    void api.list().then((next) => { if (mounted) { setSnapshot(next); publishPluginSnapshot(next); setLoaded(true); } }).catch(() => { if (mounted) setLoaded(true); });
    return () => { mounted = false; };
  }, [api, liveLoaded]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return snapshot.plugins.filter((plugin) => (filter === "all" || (filter === "enabled" ? plugin.status === "enabled" : plugin.scope === filter)) &&
      (!needle || [plugin.name, plugin.id, plugin.description].some((text) => text.toLowerCase().includes(needle))));
  }, [snapshot.plugins, filter, query]);
  const selected = snapshot.plugins.find((plugin) => plugin.id === selectedId) ?? visible[0];

  async function act<T>(operation: (plugins: PluginApi) => Promise<T>, after?: (result: T) => void) {
    if (!api) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await operation(api);
      after?.(result);
    } catch (error) {
      setNotice({ tone: "fail", text: copy.failed + pluginErrorText(error, props.locale) });
    } finally { setBusy(false); }
  }
  const apply = (next: PluginSnapshot) => { setSnapshot(next); publishPluginSnapshot(next); };
  // Names are shown in the window's language, so the toast and dialogs look the name up when they render.
  const nameOf = (id: string) => snapshot.plugins.find((plugin) => plugin.id === id)?.name ?? id;

  function toggle(plugin: PluginSummary, enabled: boolean) {
    if (!enabled) return void act((plugins) => plugins.setEnabled(plugin.id, false), apply);
    if (!plugin.executable || plugin.scope === "project") return void act((plugins) => plugins.setEnabled(plugin.id, true), apply);
    // Executable plugins go through the disclosure: describe() pins exactly what the person approves.
    void act((plugins) => plugins.describe(plugin.id), (described) => setDisclosure({ plugin, ...described }));
  }

  function install(options?: { confirmDowngrade: string }) {
    void act((plugins) => plugins.installFromFolder(options), (result) => {
      if (!result) return;
      if ("downgrade" in result) { setDowngrade(result.downgrade); return; }
      apply(result.snapshot);
      setSelectedId(result.installed);
      setToast({ installed: result.installed });
    });
  }

  if (!api) return <p className="pl-empty" role="status">{copy.unavailable}</p>;

  const actions = (
    <div className="pl-header-actions">
      {api.scaffold ? (
        <button type="button" className="wb-btn" disabled={busy} onClick={() => setScaffoldOpenSignal((n) => n + 1)}>{copy.createPlugin}</button>
      ) : null}
      <button type="button" className="wb-btn" disabled={busy} onClick={() => install()}>{copy.install}</button>
      <div className="pl-menu-anchor">
        <button type="button" className="wb-icon-btn" aria-label={copy.more} aria-haspopup="menu" aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}><MoreHorizontal size={16} strokeWidth={1.75} /></button>
        {menuOpen ? (
          <Menu onClose={() => setMenuOpen(false)} items={[
            { label: copy.openRoot, icon: <FolderOpen size={16} strokeWidth={1.75} />, run: () => void api.openFolder() },
            { label: copy.reloadAll, icon: <RefreshCw size={16} strokeWidth={1.75} />, run: () => void act((plugins) => plugins.reload(), apply) },
          ]} />
        ) : null}
      </div>
    </div>
  );

  return (
    <section className="pl-manager" aria-label={copy.title} ref={managerRef}>
      {/* In Customize the actions sit in the page header; elsewhere the manager carries its own header. */}
      {props.actionsSlot ? createPortal(actions, props.actionsSlot) : (
        <header className="pl-header">
          <div>
            <h2 className="pl-title">{copy.title}</h2>
            <p className="pl-description">{copy.description}</p>
          </div>
          {actions}
        </header>
      )}

      <div className="pl-layout">
        <div className="pl-master">
          <div className="wb-row pl-restricted">
            <div className="wb-row-text">
              <strong className="wb-row-title">{copy.restricted}</strong>
              <span className="wb-row-meta">{copy.restrictedDescription}</span>
            </div>
            <Switch label={copy.restricted} checked={snapshot.restricted}
              onChange={(value) => { if (!busy) void act((plugins) => plugins.setRestricted(value), apply); }} />
          </div>

          <div className="pl-toolbar">
            <div className="wb-segmented" role="radiogroup" aria-label={copy.title}>
              {(Object.keys(copy.filters) as Filter[]).filter((id) => id !== "project" || snapshot.plugins.some((plugin) => plugin.scope === "project")).map((id) => (
                <button key={id} type="button" role="radio" aria-checked={filter === id} className="wb-segment"
                  onClick={() => setFilter(id)}>{copy.filters[id]}</button>
              ))}
            </div>
            <label className="pl-search">
              <Search size={14} aria-hidden="true" />
              <input type="search" value={query} placeholder={copy.search} aria-label={copy.search} onChange={(event) => setQuery(event.target.value)} />
            </label>
          </div>

          {notice ? <p className={`pl-notice is-${notice.tone}`} role={notice.tone === "fail" ? "alert" : "status"}>{notice.text}</p> : null}

          <ul className="pl-list" aria-label={copy.title}>
            {visible.map((plugin) => (
              <PluginRow key={plugin.scope + plugin.id + plugin.path} plugin={plugin} copy={copy} restricted={snapshot.restricted}
                selected={plugin.id === selected?.id} busy={busy} onSelect={() => setSelectedId(plugin.id)}
                onToggle={(value) => toggle(plugin, value)} />
            ))}
            {!visible.length ? <li className="pl-empty">{!loaded ? copy.loading : snapshot.plugins.length
              ? <EmptyState icon={<Puzzle size={16} strokeWidth={1.75} />} title={copy.empty} help={copy.noMatchHelp} />
              : <EmptyState icon={<Puzzle size={16} strokeWidth={1.75} />} title={copy.emptyTitle} help={copy.emptyHelp} />}</li> : null}
          </ul>
        </div>
        {selected ? (
          <PluginDetails key={selected.id} plugin={selected} snapshot={snapshot} copy={copy} locale={props.locale} busy={busy}
            onToggle={(value) => toggle(selected, value)} onOpen={() => void api.openFolder(selected.id)}
            onReload={() => void act((plugins) => plugins.reload(), apply)} onUninstall={() => setUninstalling(selected)}
            onSetting={(key, value) => void act((plugins) => plugins.setSetting(key, value), apply)} />
        ) : <p className="pl-details pl-empty">{copy.select}</p>}
      </div>


      {/* Inside the manager (not a portal) so the theme tokens of the shell still apply. */}
      <Suspense fallback={null}>
        <PluginScaffolder locale={props.locale} openSignal={scaffoldOpenSignal} onCreated={(pluginId) => {
          void act((plugins) => plugins.reload(), (next) => { apply(next); setSelectedId(pluginId); setToast({ installed: pluginId }); });
        }} />
      </Suspense>
      <div className="pl-toast-region" role="status" aria-live="polite" style={toastBox ? { left: toastBox.left, right: toastBox.right } : undefined}>{toast ? <div className="pl-toast"><Check size={16} aria-hidden="true" />{copy.installed(nameOf(toast.installed))}</div> : null}</div>
      {disclosure ? (
        <DisclosureDialog disclosure={disclosure} copy={copy} locale={props.locale} busy={busy}
          onCancel={() => setDisclosure(null)}
          onAllow={() => {
            const { plugin, manifestSha256, filesSha256, capabilities } = disclosure;
            void act((plugins) => plugins.setEnabled(plugin.id, true, { manifestSha256, capabilities, ...(filesSha256 ? { filesSha256 } : {}) }),
              (next) => { apply(next); setDisclosure(null); });
          }} />
      ) : null}
      {uninstalling ? (
        <UninstallDialog plugin={uninstalling} copy={copy} busy={busy} onCancel={() => setUninstalling(null)}
          onConfirm={(keepData) => void act((plugins) => plugins.uninstall(uninstalling.id, { keepData }), (next) => {
            apply(next); setUninstalling(null); setSelectedId(null);
          })} />
      ) : null}
      {downgrade ? (
        <Dialog title={copy.downgradeTitle(nameOf(downgrade.id))} onCancel={() => setDowngrade(null)} copy={copy}
          primary={{ label: copy.downgrade, run: () => { const token = downgrade.token; setDowngrade(null); install({ confirmDowngrade: token }); }, disabled: busy }}>
          <p>{copy.downgradeBody(downgrade.from, downgrade.to)}</p>
        </Dialog>
      ) : null}
    </section>
  );
}

function PluginIcon({ plugin, size }: { plugin: PluginSummary; size: 32 | 48 }) {
  return (
    <span className={`pl-icon pl-icon-${size}`} aria-hidden="true">
      {/* Built-in icons are monochrome: the image is only a mask over the muted text colour. User icons keep their colours. */}
      {plugin.icon && plugin.scope === "builtin" ? <span className="pl-icon-mask" style={{ WebkitMaskImage: `url("${plugin.icon}")`, maskImage: `url("${plugin.icon}")` }} />
        : plugin.icon ? <img src={plugin.icon} alt="" width={size === 48 ? 40 : 24} height={size === 48 ? 40 : 24} draggable={false} />
        : <Puzzle className="pl-icon-fallback" size={size === 48 ? 24 : 16} strokeWidth={1.75} />}
    </span>
  );
}

/** An enabled plugin whose code restricted mode keeps off. */
const blockedByRestricted = (plugin: PluginSummary, restricted: boolean) => restricted && plugin.enabled && plugin.executable && plugin.scope !== "project";
const switchOn = (plugin: PluginSummary, restricted: boolean) => plugin.enabled && plugin.status !== "needs-approval" && !blockedByRestricted(plugin, restricted);

function statusOf(plugin: PluginSummary, restricted: boolean, copy: PluginCopy): { tone: "wait" | "fail" | "meta"; text: string } | undefined {
  const errors = plugin.problems.filter((problem) => problem.severity === "error").length;
  if (plugin.status === "needs-approval") return { tone: "wait", text: copy.changed };
  if (plugin.status === "incompatible") return { tone: "fail", text: copy.incompatible };
  if (plugin.status === "error" || errors) return { tone: "fail", text: copy.problems(Math.max(1, errors)) };
  if (plugin.status === "untrusted-workspace") return { tone: "meta", text: copy.untrusted };
  if (blockedByRestricted(plugin, restricted)) return { tone: "meta", text: copy.restrictedOff };
  return undefined;
}

function PluginRow({ plugin, copy, restricted, selected, busy, onSelect, onToggle }: {
  plugin: PluginSummary; copy: PluginCopy; restricted: boolean; selected: boolean; busy: boolean; onSelect: () => void; onToggle: (value: boolean) => void;
}) {
  const badges = BADGE_ORDER.filter((key) => plugin.contributes[key] > 0);
  const status = statusOf(plugin, restricted, copy);
  const canToggle = plugin.status !== "error" && plugin.status !== "incompatible" && plugin.status !== "untrusted-workspace";
  return (
    <li className={`pl-row wb-selectable${selected ? " is-selected" : ""}`} data-plugin-id={plugin.id}>
      <button type="button" className="pl-row-main" aria-current={selected ? "true" : undefined} onClick={onSelect}>
        <PluginIcon plugin={plugin} size={32} />
        <span className="pl-row-text">
          <span className="pl-row-line">
            <strong>{plugin.name}</strong>
          </span>
          <span className="pl-row-description">{plugin.description}</span>
        </span>
      </button>
      <span className="pl-row-badges">
        {status ? (
          <span className={`pl-status is-${status.tone}`}>{status.tone === "wait" ? <TriangleAlert size={12} aria-hidden="true" /> : null}{status.text}</span>
        ) : (
          <>
            {badges.length === 1 ? <ContributionBadge kind={badges[0]} copy={copy} runsScripts={plugin.executables?.some((item) => item.kind === "skill")} />
              : badges.length > 1 ? <span className="wb-badge">{copy.parts(badges.length)}</span> : null}
          </>
        )}
      </span>
      <Switch label={blockedByRestricted(plugin, restricted) ? `${plugin.name}: ${copy.restrictedOff}` : copy.enable(plugin.name)}
        checked={switchOn(plugin, restricted)} disabled={busy || !canToggle || blockedByRestricted(plugin, restricted)} onChange={onToggle} />
    </li>
  );
}

function ContributionBadge({ kind, copy, runsScripts }: { kind: keyof PluginContributionCounts; copy: PluginCopy; runsScripts?: boolean }) {
  const executable = EXECUTABLE_BADGES.has(kind) || Boolean(runsScripts && (kind === "skills" || kind === "promptTemplates"));
  return (
    <span className={`wb-badge${executable ? " wb-badge--wait" : ""}`}>
      {executable ? <Cpu size={10} aria-hidden="true" /> : null}{copy.badges[kind]}
    </span>
  );
}

const KIND_ICONS: Record<PluginInventoryItem["kind"], typeof Palette> = {
  theme: Palette, command: Slash, skill: BookOpen, promptTemplate: FileText, keybinding: Keyboard, setting: Settings2,
  extension: Cpu, mcp: Plug, executableFiles: Cpu,
};

function PluginDetails({ plugin, snapshot, copy, locale, busy, onToggle, onOpen, onReload, onUninstall, onSetting }: {
  plugin: PluginSummary; snapshot: PluginSnapshot; copy: PluginCopy; locale: Locale; busy: boolean; onToggle: (value: boolean) => void;
  onOpen: () => void; onReload: () => void; onUninstall: () => void; onSetting: (key: string, value: string | number | boolean) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [overrides] = usePreference("keyboard.overrides");
  const settings = snapshot.settings.filter((setting) => setting.pluginId === plugin.id);
  const conflicts = resolvePluginKeybindings(snapshot.keybindings, overrides).conflicts.filter((item) => item.binding.pluginId === plugin.id);
  const canToggle = plugin.status !== "error" && plugin.status !== "incompatible" && plugin.status !== "untrusted-workspace";
  const inventory = plugin.inventory ?? [];
  const permissions = [
    ...(plugin.executables ?? []).map((item) => `${copy.kinds[item.kind]} · ${item.id}`),
    ...plugin.capabilities.map((capability) => capabilitySentence(capability, locale)),
  ];
  return (
    <article className="pl-details" aria-label={plugin.name}>
      <header className="pl-details-header">
        <PluginIcon plugin={plugin} size={48} />
        <div className="pl-details-title">
          <h3>{plugin.name}</h3>
          <p>
            <span>{plugin.version}</span>
            {plugin.author ? <span> · {plugin.author.name}</span> : null}
            {plugin.homepage ? <span> · <a href={plugin.homepage} target="_blank" rel="noreferrer">{copy.homepage} ↗</a></span> : null}
            <span> · {copy.scope[plugin.scope]}</span>
          </p>
        </div>
        <span className="pl-switch-label" aria-hidden="true">{blockedByRestricted(plugin, snapshot.restricted) ? copy.restrictedOff
          : switchOn(plugin, snapshot.restricted) ? copy.on : copy.off}</span>
        <Switch label={blockedByRestricted(plugin, snapshot.restricted) ? `${plugin.name}: ${copy.restrictedOff}` : copy.enable(plugin.name)}
          checked={switchOn(plugin, snapshot.restricted)} disabled={busy || !canToggle || blockedByRestricted(plugin, snapshot.restricted)} onChange={onToggle} />
        <div className="pl-menu-anchor">
          <button type="button" className="wb-icon-btn" aria-label={copy.more} aria-haspopup="menu" aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}><MoreHorizontal size={16} strokeWidth={1.75} /></button>
          {menuOpen ? (
            <Menu onClose={() => setMenuOpen(false)} items={[
              { label: copy.openFolder, icon: <FolderOpen size={16} strokeWidth={1.75} />, run: onOpen },
              { label: copy.reload, icon: <RefreshCw size={16} strokeWidth={1.75} />, run: onReload },
              ...(plugin.scope === "user" ? [{ label: copy.uninstall, icon: <Trash2 size={16} strokeWidth={1.75} />, run: onUninstall, danger: true }] : []),
            ]} />
          ) : null}
        </div>
      </header>

      <Section title={copy.sections.about}><p className="pl-prose">{plugin.description}</p></Section>

      <Section title={copy.sections.adds}>
        {inventory.length ? (
          <ul className="pl-inventory">
            {inventory.map((item, index) => {
              const Icon = KIND_ICONS[item.kind];
              // A shortcut row reads as keycaps plus the command it runs; JSON pointers stay in Problems.
              const target = item.kind === "keybinding" ? inventory.find((other) => other.kind === "command" && other.id === item.command)?.label ?? item.command : undefined;
              const row = (
                <>
                  <Icon size={14} aria-hidden="true" className="pl-kind-icon" />
                  <span className="pl-inventory-text">
                    <span className="pl-inventory-line">
                      {item.kind === "keybinding" && item.key ? <Keycaps chord={item.key} /> : null}
                      <span className="pl-inventory-label">{target ?? item.label}</span>
                      <span className="pl-inventory-kind">{inventoryKindLabel(item.kind, locale)}</span>
                    </span>
                  </span>
                </>
              );
              return (
                <li key={item.kind + item.id + index}>
                  {item.body || item.files ? (
                    <details className="pl-expand">
                      <summary><ChevronRight size={12} aria-hidden="true" className="pl-chevron" />{row}</summary>
                      <pre className="pl-body" aria-label={copy.showText}>{item.body ?? item.files?.join("\n")}</pre>
                    </details>
                  ) : <div className="pl-inventory-row">{row}</div>}
                </li>
              );
            })}
          </ul>
        ) : <p className="pl-meta">{copy.nothingAdded}</p>}
        {inventory.some((item) => !item.path.includes("#/")) ? (
          <details className="wb-disclosure pl-files">
            <summary>{copy.showFiles}</summary>
            <ul className="pl-file-list">
              {inventory.filter((item) => !item.path.includes("#/")).map((item, index) => <li key={item.kind + item.id + index}><MiddlePath path={item.path} className="pl-path" /></li>)}
            </ul>
          </details>
        ) : null}
      </Section>

      <Section title={copy.sections.permissions}>
        {permissions.length ? (
          <ul className="pl-permissions">
            {(plugin.executables?.length ? [copy.unsandboxed, ...permissions] : permissions).map((sentence) => (
              <li key={sentence}><ShieldAlert size={14} aria-hidden="true" />{sentence}</li>
            ))}
          </ul>
        ) : <p className="pl-meta">{copy.noPermissions}</p>}
      </Section>

      {plugin.contributes.settings ? (
        <Section title={copy.sections.settings}>
          {settings.length ? <div className="pl-settings">{settings.map((setting) => (
            <SettingRow key={setting.key} setting={setting} copy={copy} busy={busy} onChange={(value) => onSetting(setting.key, value)} />
          ))}</div> : <p className="pl-meta">{copy.settingsOff}</p>}
        </Section>
      ) : null}

      {conflicts.length ? (
        <Section title={copy.sections.keys}>
          <ul className="pl-problems">
            {conflicts.map((conflict) => (
              <li key={conflict.binding.key}><TriangleAlert size={14} aria-hidden="true" className="is-wait" />
                <span>{copy.conflict[conflict.reason]}</span><code className="pl-path">{conflict.binding.key}</code></li>
            ))}
          </ul>
        </Section>
      ) : null}

      {plugin.problems.length ? (
        <Section title={copy.sections.problems}>
          <ul className="pl-problems">
            {plugin.problems.map((problem, index) => (
              <li key={index}>
                {problem.severity === "error" ? <CircleAlert size={14} aria-hidden="true" className="is-fail" /> : <TriangleAlert size={14} aria-hidden="true" className="is-wait" />}
                <span>{problem.message}</span>
                {problem.pointer ? <code className="pl-path">{problem.pointer}</code> : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </article>
  );
}

/** A long path that keeps its start and its end: the middle gives way, and the full text is a Copy button away. */
function MiddlePath({ path, className, copy }: { path: string; className?: string; copy?: PluginCopy }) {
  const [copied, setCopied] = useState(false);
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const split = Math.min(Math.max(cut, path.length - 28), path.length);
  return <span className="pl-midpath">
    <code className={className} title={path}><span className="pl-midpath-head">{path.slice(0, split)}</span><span className="pl-midpath-tail">{path.slice(split)}</span></code>
    {copy ? <button type="button" className="wb-icon-btn" aria-label={copied ? copy.copiedPath : copy.copyPath} title={copied ? copy.copiedPath : copy.copyPath}
      onClick={() => { void navigator.clipboard?.writeText(path).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1600); }, () => undefined); }}>
      {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}</button> : null}
  </span>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="pl-section"><h4>{title}</h4>{children}</section>;
}

function SettingRow({ setting, copy, busy, onChange }: { setting: PluginSettingContribution; copy: PluginCopy; busy: boolean;
  onChange: (value: string | number | boolean) => void }) {
  const [draft, setDraft] = useState(setting.sensitive ? "" : String(setting.value));
  useEffect(() => { if (!setting.sensitive) setDraft(String(setting.value)); }, [setting.value, setting.sensitive]);
  const id = "pl-setting-" + setting.key.replace(/[^a-zA-Z0-9-]/g, "-");
  const label = (
    <span className="wb-row-text">
      <label className="wb-row-title" htmlFor={id}>{setting.title}</label>
      {setting.description ? <span className="wb-row-meta">{setting.description}</span> : null}
      {setting.sensitive ? <span className="wb-row-meta">{setting.hasValue ? copy.secretSet : copy.secretEmpty}</span> : null}
    </span>
  );
  let control: ReactNode;
  if (setting.type === "boolean") {
    control = <Switch label={setting.title} checked={setting.value === true} disabled={busy} onChange={onChange} />;
  } else if (setting.type === "enum") {
    control = (
      <PaneSelect id={id} label={setting.title} className="pl-input" value={String(setting.value)} disabled={busy} onChange={onChange}>
        {(setting.enum ?? []).map((option) => <option key={option} value={option}>{option}</option>)}
      </PaneSelect>
    );
  } else {
    const commit = () => {
      if (setting.type === "number") {
        // An emptied field puts the saved value back; Number("") would be 0.
        if (draft.trim() === "") { setDraft(String(setting.value)); return; }
        const value = Number(draft);
        if (Number.isFinite(value) && value !== setting.value) onChange(value);
      } else if (setting.sensitive ? draft !== "" : draft !== setting.value) {
        onChange(draft);
        if (setting.sensitive) setDraft("");
      }
    };
    control = (
      <span className="pl-setting-input">
        <input id={id} className="pl-input" type={setting.sensitive ? "password" : setting.type === "number" ? "number" : "text"} value={draft}
          autoComplete="off" disabled={busy} placeholder={setting.sensitive ? copy.secretPlaceholder : undefined}
          onChange={(event) => setDraft(event.target.value)} onBlur={setting.sensitive ? undefined : commit}
          onKeyDown={(event) => { if (event.key === "Enter") commit(); }} />
        {setting.sensitive ? <button type="button" className="wb-btn" disabled={busy || !draft} onClick={commit}>{copy.save}</button> : null}
        {setting.sensitive && setting.hasValue ? <button type="button" className="wb-btn wb-btn--ghost" disabled={busy} onClick={() => onChange("")}>{copy.clear}</button> : null}
      </span>
    );
  }
  return <div className="wb-row pl-setting">{label}<span className="wb-row-control">{control}</span></div>;
}


function Menu({ items, onClose }: { items: Array<{ label: string; icon: ReactNode; run: () => void; danger?: boolean }>; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const away = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) onClose(); };
    window.addEventListener("pointerdown", away);
    return () => window.removeEventListener("pointerdown", away);
  }, [onClose]);
  return (
    <div ref={ref} className="wb-menu pl-menu" role="menu" onKeyDown={(event) => {
      const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === "Escape") { event.stopPropagation(); onClose(); }
      else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }
    }}>
      {items.map((item) => (
        <button key={item.label} type="button" role="menuitem" className={`wb-menu-item${item.danger ? " is-danger" : ""}`} onClick={() => { onClose(); item.run(); }}>
          <span className="wb-menu-icon">{item.icon}</span><span className="wb-menu-label">{item.label}</span>
        </button>
      ))}
    </div>
  );
}

function Dialog({ title, children, onCancel, primary, copy, wide }: { title: string; children: ReactNode; onCancel: () => void; copy: PluginCopy; wide?: boolean;
  primary: { label: string; run: () => void; disabled?: boolean; danger?: boolean } }) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useMemo(() => "pl-dialog-" + Math.random().toString(36).slice(2), []);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    // Cancel is the default: focused at once and again after the frame, in case the opener moved focus.
    cancelRef.current?.focus();
    const frame = requestAnimationFrame(() => { if (!dialogRef.current?.contains(document.activeElement)) cancelRef.current?.focus(); });
    return () => { cancelAnimationFrame(frame); previous?.focus?.(); };
  }, []);
  return (
    <div className="pl-scrim" onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
      <div ref={dialogRef} className={`pl-dialog${wide ? " is-wide" : ""}`} role="dialog" aria-modal="true" aria-labelledby={titleId}
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.stopPropagation(); onCancel(); return; }
          if (event.key !== "Tab") return;
          const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>("button:not(:disabled), input, summary, a[href]") ?? [])];
          if (!focusable.length) return;
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }}>
        <button type="button" className="wb-icon-btn pl-dialog-close" aria-label={copy.cancel} onClick={onCancel}><X size={16} strokeWidth={1.75} /></button>
        <h2 id={titleId}>{title}</h2>
        <div className="pl-dialog-body">{children}</div>
        <div className="pl-dialog-actions">
          <button ref={cancelRef} type="button" className="wb-btn" onClick={onCancel}>{copy.cancel}</button>
          <button type="button" className={`wb-btn ${primary.danger ? "wb-btn--danger-solid" : "wb-btn--primary"}`} disabled={primary.disabled} onClick={primary.run}>{primary.label}</button>
        </div>
      </div>
    </div>
  );
}

function DisclosureDialog({ disclosure, copy, locale, busy, onCancel, onAllow }: { disclosure: Disclosure; copy: PluginCopy; locale: Locale; busy: boolean;
  onCancel: () => void; onAllow: () => void }) {
  const texts = (disclosure.plugin.inventory ?? []).filter((item) => item.body);
  return (
    <Dialog title={copy.disclosureTitle(disclosure.plugin.name)} copy={copy} onCancel={onCancel} primary={{ label: copy.allow, run: onAllow, disabled: busy }}>
      <p>{copy.disclosureBody}</p>
      <ul className="pl-executables">
        {disclosure.executables.map((item) => (
          <li key={item.kind + item.id} className="pl-executable">
            <strong>{copy.kinds[item.kind]} · {item.id}</strong>
            <details className="pl-expand pl-executable-details">
              <summary><ChevronRight size={12} aria-hidden="true" className="pl-chevron" />{copy.showDetails}</summary>
              <code>{item.detail}</code>
            </details>
          </li>
        ))}
      </ul>
      <p className="pl-unsandboxed"><ShieldAlert size={14} aria-hidden="true" />{copy.unsandboxed}</p>
      <p className="pl-source"><span>{copy.unverified}</span><MiddlePath path={disclosure.plugin.path} className="pl-path" copy={copy} /></p>
      {disclosure.capabilities.length ? (
        <>
          <p className="pl-meta">{copy.capabilitiesTitle}</p>
          <ul className="pl-capabilities">
            {disclosure.capabilities.map((capability) => <li key={capability}><span className="pl-bullet" aria-hidden="true" />{capabilitySentence(capability, locale)}</li>)}
          </ul>
        </>
      ) : null}
      {texts.length ? (
        <details className="pl-expand pl-disclosure-texts">
          <summary><ChevronRight size={12} aria-hidden="true" className="pl-chevron" />{copy.instructionsTitle} ({texts.length})</summary>
          {texts.map((item) => <div key={item.path}><code className="pl-path">{item.path}</code><pre className="pl-body">{item.body}</pre></div>)}
        </details>
      ) : null}
      <p className="pl-footnote">{copy.restrictedNote}<br />{copy.footnote}</p>
    </Dialog>
  );
}

function UninstallDialog({ plugin, copy, busy, onCancel, onConfirm }: { plugin: PluginSummary; copy: PluginCopy; busy: boolean; onCancel: () => void;
  onConfirm: (keepData: boolean) => void }) {
  const [keepData, setKeepData] = useState(false);
  return (
    <Dialog title={copy.uninstallTitle(plugin.name)} copy={copy} onCancel={onCancel}
      primary={{ label: copy.uninstall, run: () => onConfirm(keepData), disabled: busy, danger: true }}>
      <p>{copy.uninstallBody}</p>
      <label className="pl-check"><input type="checkbox" checked={keepData} onChange={(event) => setKeepData(event.target.checked)} />{copy.keepData}</label>
    </Dialog>
  );
}

