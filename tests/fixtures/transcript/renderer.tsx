import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { WorkbenchToolActivity } from "../../../src/WorkbenchToolActivity";
import { workbenchText } from "../../../src/workbenchCopy";
import type { ToolRun } from "../../../src/types";
import { preloadTranscriptMarkdown, TranscriptMarkdown } from "../../../src/transcript/TranscriptMarkdown";
import { TranscriptReasoningViewport } from "../../../src/transcript/TranscriptReasoningViewport";
import { useTranscriptDisclosure, WorkbenchTranscriptViewport, type TranscriptPosition, type TranscriptRow,
  type TranscriptViewportHandle } from "../../../src/transcript/WorkbenchTranscriptViewport";

type FixtureRow = { kind: "assistant" | "tool" | "stream"; source: string; reasoning?: string };
const count = 4_400;
const expandable = "turn-2018";
const note = "Review the measured workspace state. Preserve this text at the same scroll location. ";
const rows: TranscriptRow<FixtureRow>[] = Array.from({ length: count }, (_, index) => {
  const tool = index % 44 === 0 || "turn-" + index === expandable;
  const source = Array.from({ length: 1 + index % 6 }, (_, number) =>
    `Step ${number + 1} in turn ${index}. ${note.repeat(1 + (index + number) % 3)}`).join("\n\n");
  return { id: "turn-" + index, estimatedHeight: tool ? 46 : 55 + 28 * (1 + index % 6),
    value: { kind: tool ? "tool" : "assistant", source } };
});

const startedAt = Date.now();
const tools: ToolRun[] = Array.from({ length: 41 }, (_, number) => ({
  id: "observed-tool-" + number, name: number < 30 ? "read" : number < 40 ? "grep" : "powershell",
  status: "done", startedAt, endedAt: startedAt + 250 + number, result: "Tool result " + number + " " + note,
}));
const text = workbenchText("en");

function Activity() {
  const [open, setOpen] = useTranscriptDisclosure("tool-trace");
  return <details className="fixture-tools" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Workspace tool evidence</summary>
    {open ? <>
      <WorkbenchToolActivity runs={tools} text={text} />
      {Array.from({ length: 17 }, (_, index) => <p key={index}>{note}</p>)}
    </> : null}
  </details>;
}

function renderRow({ value, id }: TranscriptRow<FixtureRow>) {
  if (value.kind === "tool") return <Activity />;
  return <article data-card={id}>
    {value.reasoning ? <TranscriptReasoningViewport label="Reasoning">
      <div className="reasoning"><TranscriptMarkdown source={value.reasoning} streaming /></div>
    </TranscriptReasoningViewport> : null}
    <TranscriptMarkdown source={value.source} streaming={value.kind === "stream"} />
  </article>;
}

const sessionShifts: Array<{ at: number; value: number; recent: boolean }> = [];
const shiftObserver = new PerformanceObserver((entries) => {
  for (const entry of entries.getEntries()) {
    const shift = entry as PerformanceEntry & { value: number; hadRecentInput: boolean };
    sessionShifts.push({ at: shift.startTime, value: shift.value, recent: shift.hadRecentInput });
  }
});
shiftObserver.observe({ type: "layout-shift", buffered: true });

function scrollport() { return document.querySelector<HTMLDivElement>(".fixture-transcript")!; }
function rectOf(id: string) {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-transcript-row]"))
    .find((element) => element.dataset.transcriptRow === id)?.getBoundingClientRect().top ?? null;
}
const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function Fixture() {
  const api = useRef<TranscriptViewportHandle>(null);
  const [size, setSize] = useState(() => ({ source: "### Live output\n\n", reasoning: "Review the Git state.\n\n" }));
  const [following, setFollowing] = useState(true);
  useEffect(() => {
    function snapshot(id?: string) {
      const node = scrollport();
      return {
        position: api.current!.capture(),
        top: node.scrollTop, max: node.scrollHeight - node.clientHeight,
        mounted: node.querySelectorAll("[data-transcript-row]").length,
        focus: (document.activeElement as HTMLElement)?.dataset.transcriptRow,
        marker: id ? rectOf(id) : null,
      };
    }
    Object.assign(window, { transcriptFixture: {
      reveal: (id: string, focus = false, align: "start" | "center" = "center") => api.current!.reveal(id, { align, focus }),
      restore: (position: TranscriptPosition) => api.current!.restore(position),
      follow: () => api.current!.setFollowing(true),
      count,
      expandable,
      snapshot,
      changeTool: () => {
        const detail = document.querySelector<HTMLDetailsElement>("[data-transcript-row='" + expandable + "'] .fixture-tools");
        if (!detail) throw new Error("The measured tool row is not mounted");
        detail.open = !detail.open;
      },
      toolOpen: () => document.querySelector<HTMLDetailsElement>("[data-transcript-row='" + expandable + "'] .fixture-tools")?.open ?? false,
      async stream(iterations: number, periodMs: number, tracked?: string) {
        let source = "### Live output\n\n";
        let reasoning = "Review the Git state.\n\n";
        setSize({ source, reasoning });
        await later(125);
        const start = performance.now();
        const frameTimes: number[] = [];
        let frameId = 0;
        let delta = 0;
        const initial = tracked ? rectOf(tracked) : null;
        const mark = (timestamp: number) => {
          frameTimes.push(timestamp);
          if (tracked && initial !== null) {
            const current = rectOf(tracked);
            if (current !== null) delta = Math.max(delta, Math.abs(initial - current));
          }
          frameId = requestAnimationFrame(mark);
        };
        frameId = requestAnimationFrame(mark);
        for (let index = 0; index < iterations; index++) {
          await later(periodMs);
          switch (index % 6) {
            case 0:
              source += "\n\nA *measured paragraph* " + note + index;
              break;
            case 3:
              source += "\n\n```ts\nexport const update" + index + " = true;\n```\n\n";
              break;
            default:
              source += " " + note;
          }
          reasoning += index % 2 ? "Consider the next turn.\n\n" : "**Real rendered thought fragments.** ";
          setSize({ source, reasoning });
        }
        await later(125);
        cancelAnimationFrame(frameId);
        const end = performance.now();
        const entries = sessionShifts.filter((event) => event.at >= start && event.at <= end);
        return { ...snapshot(tracked), layoutShift: entries.filter((event) => !event.recent).reduce((sum, event) => sum + event.value, 0),
          rawShifts: entries, frames: frameTimes.slice(1).map((point, index) => point - frameTimes[index]),
          maxAnchorDrift: delta, sourceLength: source.length, reasoningLength: reasoning.length, visibility: document.visibilityState };
      },
      async settle() { await nextFrame(); await nextFrame(); },
    } });
  }, []);
  return <main>
    <header>Transcript rendering fixture
      <button type="button" onClick={() => api.current?.setFollowing(true)} disabled={following}>Follow latest</button>
    </header>
    <WorkbenchTranscriptViewport rows={rows}
      live={{ id: "latest", estimatedHeight: 84, value: { kind: "stream", ...size } }}
      apiRef={api} onFollowChange={setFollowing} label="Transcript"
      className="fixture-transcript" contentClassName="fixture-inner" renderRow={renderRow} />
  </main>;
}

void preloadTranscriptMarkdown().then(() => createRoot(document.querySelector("#root")!).render(<Fixture />));
