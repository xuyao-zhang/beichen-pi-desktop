import { useEffect, useRef, useState } from "react";
import { PaneSelect } from "./design/MenuSelect";
import { ChevronDown, ChevronUp, GitBranch, Plus, RotateCw, Square, Terminal as TerminalIcon } from "lucide-react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import type { Locale } from "./types";
import {
  activeTerminal, INPUT_QUEUE_BYTES, terminalInput, terminalScopeMatches, terminalSize,
  type TerminalApi, type TerminalCapability, type TerminalTab,
} from "./terminalTypes";
import { terminalKeyRoute } from "./terminalKeys";
import { terminalTheme } from "./terminalTheme";
import "@xterm/xterm/css/xterm.css";
import "./workbenchTerminal.css";

const copy = {
  en: {
    panel: "Terminal", tabs: "Terminal sessions", create: "New terminal", reopen: "Reopen",
    hide: "Hide terminal", show: "Show terminal", stop: "Stop terminal", unavailable: "Select a managed worktree to open PowerShell.",
    worktreeTitle: "Managed worktree required",
    worktreeBody: "A managed worktree isolates shell execution in a dedicated Git branch and sandboxed directory so your current checkout stays protected.",
    worktreeCta: "Create worktree & open terminal",
    bindingWorktree: "Creating worktree…",
    bindFailed: "Could not create or bind a managed worktree.",
    bindUnavailable: "Worktree binding is unavailable in this environment.",
    sandboxUnavailable: "Windows AppContainer sandbox is unavailable on this system, so the isolated terminal cannot start.",
    unsupported: "The integrated ConPTY terminal is not supported in this environment.",
    starting: "Starting", running: "Running", closing: "Stopping", closed: "Closed", interrupted: "Interrupted", failed: "Failed",
    scope: "One active terminal per worktree", clipped: "Earlier output was clipped.",
    inputLimit: "The terminal input queue is full. Paste a smaller block.", loading: "Reading terminal state…",
  },
  zh: {
    panel: "终端", tabs: "终端会话", create: "新建终端", reopen: "重新打开",
    hide: "收起终端", show: "展开终端", stop: "停止终端", unavailable: "选择受控工作树后可打开 PowerShell。",
    worktreeTitle: "需要绑定受控工作树",
    worktreeBody: "受控工作树会在独立的 Git 分支与受限沙箱目录中隔离执行 Shell 命令，防止当前工作区文件被意外修改。",
    worktreeCta: "创建工作树并打开终端",
    bindingWorktree: "正在创建工作树…",
    bindFailed: "无法创建或绑定受控工作树。",
    bindUnavailable: "当前环境暂不支持一键绑定工作树。",
    sandboxUnavailable: "当前系统的受限沙箱环境不可用，无法启动隔离终端。",
    unsupported: "当前运行环境不支持内置 ConPTY 终端。",
    starting: "正在启动", running: "运行中", closing: "正在停止", closed: "已关闭", interrupted: "已中断", failed: "失败",
    scope: "每个工作树可运行一个终端", clipped: "较早的输出已截断。",
    inputLimit: "终端输入队列已满，请缩短粘贴内容。", loading: "正在读取终端状态…",
  },
};

function isWorktreeRequired(capability: TerminalCapability | null | undefined): boolean {
  if (!capability || capability.available) return false;
  if (capability.reasonCode === "worktree_required") return true;
  if (capability.reasonCode) return false;
  return /managed\s+worktree|not\s+bound\s+to\s+a\s+managed/i.test(capability.reason ?? "");
}

function localizedUnavailableReason(capability: TerminalCapability | null | undefined, text: typeof copy.en, locale: Locale): string {
  if (!capability) return text.unavailable;
  if (capability.reasonCode === "sandbox_unavailable") return text.sandboxUnavailable;
  if (capability.reasonCode === "unsupported") return text.unsupported;
  if (capability.reasonCode === "worktree_required") return text.worktreeBody;
  if (capability.reason) {
    // Avoid exposing untranslated English backend strings in Chinese UI.
    if (locale === "zh" && !/[\u4e00-\u9fff]/.test(capability.reason)) {
      if (/sandbox|appcontainer/i.test(capability.reason)) return text.sandboxUnavailable;
      if (/unsupported|windows|conpty/i.test(capability.reason)) return text.unsupported;
      return text.unavailable;
    }
    return capability.reason;
  }
  return text.unavailable;
}

type Tone = "charcoal" | "parchment";
type TerminalProps = {
  api: TerminalApi;
  sessionId?: string;
  cwd?: string;
  locale: Locale;
  tone?: Tone;
  visible?: boolean;
  focusRequest?: number;
  onVisibilityChange?: (visible: boolean) => void;
};
const OUTPUT_LIMIT = 256 * 1024;

function TerminalViewport({ api, tab, build, tone, text, onError, focusRequest }: {
  api: TerminalApi;
  tab: TerminalTab;
  build?: number;
  tone: Tone;
  text: typeof copy.en;
  focusRequest?: number;
  onError: (message: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const live = useRef(tab);
  live.current = tab;
  const callbacks = useRef({ api, onError, text });
  callbacks.current = { api, onError, text };
  const style = useRef(tone);
  style.current = tone;
  const [clipped, setClipped] = useState(false);

  useEffect(() => {
    const node = host.current;
    if (!node) return;
    const tty = new Terminal({
      cols: live.current.columns, rows: live.current.rows, allowProposedApi: false,
      fontFamily: "'Cascadia Code', 'JetBrains Mono', Consolas, monospace", fontSize: 13,
      theme: terminalTheme(style.current), disableStdin: live.current.state !== "running",
      cursorBlink: false, cursorStyle: "block", scrollback: 1400, minimumContrastRatio: 4.5,
      windowsPty: { backend: "conpty", ...(build === undefined ? {} : { buildNumber: build }) },
      logLevel: "off", allowTransparency: false, windowOptions: {},
      linkHandler: { activate: () => undefined, allowNonHttpProtocols: false },
    });
    term.current = tty;
    const fit = new FitAddon();
    tty.loadAddon(fit);
    tty.open(node);
    const blockClipboard = tty.parser.registerOscHandler(52, () => true);
    const blockLinks = tty.parser.registerOscHandler(8, () => true);
    const blockNotifications = tty.parser.registerOscHandler(9, () => true);
    let disposed = false;
    let hydrated = false;
    let sequence = 0;
    let outputTail = "";
    let deferred: Array<{ sequence: number; chunk: string }> = [];
    let deferredBytes = 0;
    let queuedBytes = 0;
    let inputQueue = Promise.resolve();
    let writing = false;
    let resizeDelay: number | undefined;

    const fault = (error: unknown) => {
      if (!disposed) callbacks.current.onError(error instanceof Error ? error.message : String(error));
    };
    const apply = () => {
      if (writing || !outputTail || disposed || !hydrated) return;
      writing = true;
      const next = outputTail;
      outputTail = "";
      tty.write(next, () => {
        writing = false;
        if (!disposed) apply();
      });
    };
    const queue = (chunk: string) => {
      const combined = outputTail + chunk;
      if (combined.length > OUTPUT_LIMIT) setClipped(true);
      outputTail = combined.slice(-OUTPUT_LIMIT);
      apply();
    };
    const changeSize = () => {
      window.clearTimeout(resizeDelay);
      resizeDelay = window.setTimeout(() => {
        if (disposed || !node.clientWidth || !node.clientHeight) return;
        const size = fit.proposeDimensions();
        if (!size) return;
        const next = terminalSize(size.cols, size.rows);
        if (tty.cols !== next.columns || tty.rows !== next.rows) tty.resize(next.columns, next.rows);
        if (live.current.state !== "running" || (live.current.columns === next.columns && live.current.rows === next.rows)) return;
        void callbacks.current.api.resize({ terminalId: tab.terminalId, ...next }).catch(fault);
      }, 75);
    };
    const sizing = new ResizeObserver(changeSize);
    sizing.observe(node);
    changeSize();

    const outgoing = tty.onData((data) => {
      if (disposed || live.current.state !== "running") return;
      const input = terminalInput(data);
      if (!input || queuedBytes + input.bytes > INPUT_QUEUE_BYTES) {
        fault(new Error(callbacks.current.text.inputLimit));
        return;
      }
      queuedBytes += input.bytes;
      inputQueue = inputQueue.then(async () => {
        for (const chunk of input.chunks) {
          if (disposed || live.current.state !== "running") break;
          await callbacks.current.api.write({ terminalId: tab.terminalId, data: chunk });
        }
      }).catch(fault).finally(() => { queuedBytes -= input.bytes; });
    });

    tty.attachCustomKeyEventHandler((event) => {
      // Workbench chords and F6 belong to the window; returning false lets the event bubble untouched.
      const route = terminalKeyRoute(event);
      if (route !== "clipboard") return route === "shell";
      const key = event.key.toLowerCase();
      event.preventDefault();
      if (!event.isTrusted || !navigator.clipboard) return false;
      if (key === "c") {
        const selection = tty.getSelection();
        if (selection) void navigator.clipboard.writeText(selection).catch(fault);
      } else if (live.current.state === "running") {
        void navigator.clipboard.readText().then((value) => {
          if (!disposed && live.current.state === "running" && value) tty.paste(value);
        }).catch(fault);
      }
      return false;
    });

    const subscribe = callbacks.current.api.onEvent((event) => {
      if (disposed || event.type !== "output" || event.terminalId !== tab.terminalId ||
        !terminalScopeMatches(event, tab.sessionId, tab.sessionCwd)) return;
      if (!hydrated) {
        deferred.push(event);
        deferredBytes += event.chunk.length;
        while (deferredBytes > OUTPUT_LIMIT && deferred.length) {
          deferredBytes -= deferred.shift()!.chunk.length;
          setClipped(true);
        }
        return;
      }
      if (event.sequence <= sequence) return;
      if (event.sequence !== sequence + 1) setClipped(true);
      sequence = event.sequence;
      queue(event.chunk);
    });
    void callbacks.current.api.output({ terminalId: tab.terminalId }).then((snapshot) => {
      if (disposed) return;
      setClipped((current) => current || snapshot.truncated);
      sequence = snapshot.sequence;
      outputTail = snapshot.output.slice(-OUTPUT_LIMIT);
    }).catch(fault).finally(() => {
      if (disposed) return;
      hydrated = true;
      for (const event of deferred) {
        if (event.sequence > sequence) {
          if (event.sequence !== sequence + 1) setClipped(true);
          sequence = event.sequence;
          queue(event.chunk);
        }
      }
      deferred = [];
      apply();
    });

    return () => {
      disposed = true;
      sizing.disconnect();
      window.clearTimeout(resizeDelay);
      subscribe();
      outgoing.dispose();
      blockClipboard.dispose();
      blockLinks.dispose();
      blockNotifications.dispose();
      tty.dispose();
      if (term.current === tty) term.current = null;
    };
  }, [build, tab.childPid, tab.sessionCwd, tab.sessionId, tab.terminalId]);

  useEffect(() => { if (term.current) term.current.options.theme = terminalTheme(tone); }, [tone]);
  useEffect(() => { if (term.current) term.current.options.disableStdin = tab.state !== "running"; }, [tab.state]);
  useEffect(() => { if (focusRequest) term.current?.focus(); }, [focusRequest, tab.childPid]);

  return <div className="wb-terminal-output">
    {clipped ? <p className="wb-terminal-clipped" role="status">{text.clipped}</p> : null}
    <div className="wb-terminal-emulator" ref={host} aria-label={text.panel} />
  </div>;
}

export function WorkbenchTerminalPanel({ api, sessionId = "", cwd = "", locale, tone = "charcoal", visible, focusRequest, onVisibilityChange }: TerminalProps) {
  const text = copy[locale];
  const [expanded, setExpanded] = useState(true);
  const show = visible ?? expanded;
  const [selection, setSelection] = useState("");
  const [state, setState] = useState<{ key: string; tabs: TerminalTab[]; capability: TerminalCapability | null } | null>(null);
  const [notice, setNotice] = useState<{ key: string; message: string } | null>(null);
  const [opening, setOpening] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [binding, setBinding] = useState(false);
  const key = JSON.stringify([sessionId, cwd]);
  const scope = useRef(key);
  scope.current = key;
  const client = useRef(api);
  client.current = api;
  const active = state?.key === key ? state : null;
  const tabs = active?.tabs ?? [];
  const selected = tabs.find(({ terminalId }) => terminalId === selection) ?? tabs.find(activeTerminal) ?? tabs[0];
  const hasRunning = tabs.some(activeTerminal);
  const available = active?.capability?.available === true;
  const needsWorktree = isWorktreeRequired(active?.capability);
  const error = notice?.key === key ? notice.message : "";
  const showError = (message: string) => { if (scope.current === key) setNotice({ key, message }); };
  const openingRef = useRef(false);
  const pendingBindOpen = useRef<number>(0);

  useEffect(() => {
    if (!show || !sessionId || !cwd) return;
    let current = true;
    const apply = (tab: TerminalTab) => {
      if (!current || !terminalScopeMatches(tab, sessionId, cwd)) return;
      setState((old) => {
        const retained = old?.key === key ? old : { key, tabs: [], capability: null };
        const seen = retained.tabs.find(({ terminalId }) => terminalId === tab.terminalId);
        if (seen && seen.updatedAt > tab.updatedAt) return retained;
        return { ...retained, tabs: [tab, ...retained.tabs.filter(({ terminalId }) => terminalId !== tab.terminalId)] };
      });
    };
    const unsubscribe = client.current.onEvent((event) => {
      if (event.type === "output" || !terminalScopeMatches(event.tab, sessionId, cwd)) return;
      apply(event.tab);
      if (event.type === "error" && current) setNotice({ key, message: event.error });
    });
    void client.current.capabilities().then(async (capability) => {
      const listed = capability.available ? await client.current.list() : [];
      if (!current) return;
      const scopedTabs = listed.filter((tab) => terminalScopeMatches(tab, sessionId, cwd));
      setState((before) => {
        const known = new Map(listed.map((tab) => [tab.terminalId, tab]));
        if (before?.key === key) for (const tab of before.tabs) {
          if (tab.updatedAt >= (known.get(tab.terminalId)?.updatedAt ?? 0)) known.set(tab.terminalId, tab);
        }
        return { key, capability, tabs: [...known.values()].filter((tab) => terminalScopeMatches(tab, sessionId, cwd)) };
      });
      if (capability.available && pendingBindOpen.current > Date.now() && !scopedTabs.some(activeTerminal) && !openingRef.current) {
        pendingBindOpen.current = 0;
        openingRef.current = true;
        setOpening(true);
        try {
          const opened = await client.current.open();
          if (current && scope.current === key && terminalScopeMatches(opened, sessionId, cwd)) {
            setSelection(opened.terminalId);
            setState((before) => before?.key === key
              ? { ...before, tabs: [opened, ...before.tabs.filter(({ terminalId }) => terminalId !== opened.terminalId)] }
              : before);
          }
        } catch (failure) {
          if (current) setNotice({ key, message: failure instanceof Error ? failure.message : String(failure) });
        } finally {
          openingRef.current = false;
          if (current) setOpening(false);
        }
      }
    }).catch((failure: Error) => { if (current) setNotice({ key, message: failure.message }); });
    return () => { current = false; unsubscribe(); };
  }, [cwd, key, sessionId, show]);

  const bindAndOpen = async () => {
    if (binding || openingRef.current) return;
    if (typeof api.bindWorktree !== "function") {
      showError(text.bindUnavailable);
      return;
    }
    setBinding(true);
    setNotice(null);
    pendingBindOpen.current = Date.now() + 10_000;
    try {
      const result = await api.bindWorktree();
      if (!result?.ok) {
        pendingBindOpen.current = 0;
        showError(result?.error || text.bindFailed);
        return;
      }
      const capability = await api.capabilities();
      if (scope.current !== key) return;
      if (capability.available) {
        const listed = await api.list();
        if (scope.current !== key) return;
        const scoped = listed.filter((tab) => terminalScopeMatches(tab, sessionId, cwd));
        setState({ key, capability, tabs: scoped });
        if (!scoped.some(activeTerminal)) {
          pendingBindOpen.current = 0;
          openingRef.current = true;
          setOpening(true);
          try {
            const tab = await api.open();
            if (scope.current === key && terminalScopeMatches(tab, sessionId, cwd)) {
              setSelection(tab.terminalId);
              setState({ key, capability, tabs: [tab, ...scoped.filter(({ terminalId }) => terminalId !== tab.terminalId)] });
            }
          } finally {
            openingRef.current = false;
            setOpening(false);
          }
        }
      }
    } catch (failure) {
      pendingBindOpen.current = 0;
      showError(failure instanceof Error ? failure.message : text.bindFailed);
    } finally {
      setBinding(false);
    }
  };

  const open = async (terminalId?: string) => {
    if (!available || hasRunning || openingRef.current) return;
    openingRef.current = true;
    setOpening(true);
    setNotice(null);
    try {
      const tab = await api.open(terminalId ? { terminalId } : undefined);
      if (scope.current !== key || !terminalScopeMatches(tab, sessionId, cwd)) return;
      setSelection(tab.terminalId);
      setState((before) => before?.key === key ?
        { ...before, tabs: [tab, ...before.tabs.filter(({ terminalId }) => terminalId !== tab.terminalId)] } : before);
    } catch (failure) {
      showError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      openingRef.current = false;
      setOpening(false);
    }
  };

  const stop = async () => {
    if (!selected || stopping || selected.state === "closing") return;
    setStopping(true);
    setNotice(null);
    try {
      const tab = await api.close({ terminalId: selected.terminalId });
      if (scope.current === key && terminalScopeMatches(tab, sessionId, cwd)) {
        setState((before) => before?.key === key ?
          { ...before, tabs: [tab, ...before.tabs.filter(({ terminalId }) => terminalId !== tab.terminalId)] } : before);
      }
    } catch (failure) {
      showError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setStopping(false);
    }
  };

  const toggle = () => {
    setExpanded(!show);
    onVisibilityChange?.(!show);
  };

  return <section className="wb-native-terminal" aria-label={text.panel} data-expanded={show}>
    <header className="wb-terminal-header">
      <button type="button" className="wb-terminal-toggle" aria-expanded={show} aria-label={show ? text.hide : text.show} onClick={toggle}>
        <TerminalIcon size={15} aria-hidden="true" />{text.panel}
        {show ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronUp size={13} aria-hidden="true" />}
      </button>
      {show ? <>
        {tabs.length ? <PaneSelect label={text.tabs} value={selected?.terminalId ?? ""} onChange={setSelection}>
          {tabs.map((tab) => <option key={tab.terminalId} value={tab.terminalId}>{tab.title} · {text[tab.state]}</option>)}
        </PaneSelect> : null}
        <button type="button" disabled={!available || hasRunning || opening} onClick={() => void open()}
          title={hasRunning ? text.scope : undefined}><Plus size={14} aria-hidden="true" />{text.create}</button>
        {selected ? activeTerminal(selected) ?
          <button type="button" disabled={stopping || selected.state === "closing"} onClick={() => void stop()}>
            <Square size={12} aria-hidden="true" />{text.stop}
          </button> :
          <button type="button" disabled={!available || hasRunning || opening} onClick={() => void open(selected.terminalId)}>
            <RotateCw size={13} aria-hidden="true" />{text.reopen}
          </button> : null}
      </> : null}
    </header>
    {show ? <>
      {selected ? <div className="wb-terminal-status"><code title={selected.cwd}>{selected.cwd}</code></div> : null}
      {selected ? <TerminalViewport key={key + selected.terminalId + (selected.childPid ?? "")}
        api={api} tab={selected} tone={tone} text={text} build={active?.capability?.windowsBuild} onError={showError}
        focusRequest={focusRequest} /> : null}
      {!available && (!selected || active?.capability?.available === false) ? (
        needsWorktree ? <div className="wb-terminal-unbound">
          <div className="wb-terminal-unbound-head">
            <GitBranch size={16} aria-hidden="true" />
            <strong>{text.worktreeTitle}</strong>
          </div>
          <p>{text.worktreeBody}</p>
          <button type="button" className="wb-btn wb-btn--primary" disabled={binding || opening || typeof api.bindWorktree !== "function"}
            onClick={() => void bindAndOpen()}>
            <GitBranch size={14} aria-hidden="true" />
            {binding ? text.bindingWorktree : text.worktreeCta}
          </button>
        </div> : <p className="wb-terminal-message">
          {sessionId && cwd && !active?.capability && !error ? text.loading : localizedUnavailableReason(active?.capability, text, locale)}
        </p>
      ) : null}
      {error ? <p role="alert" className="wb-terminal-message wb-terminal-error">{error}</p> : null}
    </> : null}
  </section>;
}
