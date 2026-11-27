import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Plus, RotateCw, Square, Terminal as TerminalIcon } from "lucide-react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import type { Locale } from "./types";
import {
  activeTerminal, INPUT_QUEUE_BYTES, terminalInput, terminalScopeMatches, terminalSize,
  type TerminalApi, type TerminalCapability, type TerminalTab,
} from "./terminalTypes";
import "@xterm/xterm/css/xterm.css";
import "./workbenchTerminal.css";

const copy = {
  en: {
    panel: "Terminal", tabs: "Terminal sessions", create: "New terminal", reopen: "Reopen",
    hide: "Hide terminal", show: "Show terminal", stop: "Stop terminal", unavailable: "Select a managed Worktree to open PowerShell.",
    starting: "Starting", running: "Running", closing: "Stopping", closed: "Closed", interrupted: "Interrupted", failed: "Failed",
    scope: "One active terminal per Worktree", clipped: "Earlier output was clipped.",
    inputLimit: "The terminal input queue is full. Paste a smaller block.", loading: "Reading terminal state…",
  },
  zh: {
    panel: "终端", tabs: "终端会话", create: "新建终端", reopen: "重新打开",
    hide: "收起终端", show: "展开终端", stop: "停止终端", unavailable: "选择受管理的工作树后可打开 PowerShell。",
    starting: "正在启动", running: "运行中", closing: "正在停止", closed: "已关闭", interrupted: "已中断", failed: "失败",
    scope: "每个工作树可运行一个终端", clipped: "较早的输出已截断。",
    inputLimit: "终端输入队列已满，请缩短粘贴内容。", loading: "正在读取终端状态…",
  },
};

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

function terminalTheme(tone: Tone) {
  return tone === "parchment"
    ? { background: "#f8f4e9", foreground: "#362c23", cursor: "#9b553b", selectionBackground: "#dfcbbb",
      black: "#423b33", red: "#a43b35", green: "#4e7040", yellow: "#85611e", blue: "#4a638b", magenta: "#876382", cyan: "#3a7170",
      white: "#eee5d3", brightBlack: "#73655a" }
    : { background: "#1b1917", foreground: "#ebe2d3", cursor: "#d89577", selectionBackground: "#4d3e35",
      black: "#211e1b", red: "#cc7e73", green: "#a0ab7d", yellow: "#d0ac70", blue: "#91a4bd", magenta: "#c38da8", cyan: "#84a8a0",
      white: "#e6dece", brightBlack: "#a79b89" };
}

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
      if (event.type !== "keydown" || !(event.ctrlKey || event.metaKey) || !event.shiftKey) return true;
      const key = event.key.toLowerCase();
      if (key !== "c" && key !== "v") return true;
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
  const error = notice?.key === key ? notice.message : "";
  const showError = (message: string) => { if (scope.current === key) setNotice({ key, message }); };
  const openingRef = useRef(false);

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
      setState((before) => {
        const known = new Map(listed.map((tab) => [tab.terminalId, tab]));
        if (before?.key === key) for (const tab of before.tabs) {
          if (tab.updatedAt >= (known.get(tab.terminalId)?.updatedAt ?? 0)) known.set(tab.terminalId, tab);
        }
        return { key, capability, tabs: [...known.values()].filter((tab) => terminalScopeMatches(tab, sessionId, cwd)) };
      });
    }).catch((failure: Error) => { if (current) setNotice({ key, message: failure.message }); });
    return () => { current = false; unsubscribe(); };
  }, [cwd, key, sessionId, show]);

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
        {tabs.length ? <select aria-label={text.tabs} value={selected?.terminalId ?? ""} onChange={(event) => setSelection(event.currentTarget.value)}>
          {tabs.map((tab) => <option key={tab.terminalId} value={tab.terminalId}>{tab.title} · {text[tab.state]}</option>)}
        </select> : null}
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
      {!available && (!selected || active?.capability?.available === false) ? <p className="wb-terminal-message">
        {active?.capability?.reason || (sessionId && cwd && !active?.capability && !error ? text.loading : text.unavailable)}
      </p> : null}
      {error ? <p role="alert" className="wb-terminal-message wb-terminal-error">{error}</p> : null}
    </> : null}
  </section>;
}
