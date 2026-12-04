import { lazy, memo, Suspense, useDeferredValue, useLayoutEffect, useMemo, useRef } from "react";
import { advanceMarkdownStream, emptyMarkdownStream } from "./streamingMarkdown";
import "./workbenchTranscript.css";
import "./replyRhythm.css";

let markdownModule: Promise<typeof import("../MarkdownRenderer")> | undefined;
export function preloadTranscriptMarkdown() {
  return markdownModule ??= import("../MarkdownRenderer");
}

const Renderer = lazy(preloadTranscriptMarkdown);
const RenderedBlock = memo(function RenderedBlock({ source, streaming = false }: { source: string; streaming?: boolean }) {
  return <Renderer streaming={streaming}>{source}</Renderer>;
});

function StreamingBody({ source, streaming }: { source: string; streaming: boolean }) {
  const deferred = useDeferredValue(source);
  const renderedSource = streaming ? deferred : source;
  const previous = useRef(emptyMarkdownStream);
  const stream = useMemo(() => advanceMarkdownStream(previous.current, renderedSource), [renderedSource]);
  useLayoutEffect(() => { previous.current = stream; }, [stream]);
  const blocks = stream.settled.map((block) => <RenderedBlock key={block.offset} source={block.source} />);
  if (stream.offset < renderedSource.length) {
    blocks.push(<RenderedBlock key={stream.offset} source={renderedSource.slice(stream.offset)} streaming={streaming} />);
  }
  return <>{blocks}</>;
}

export const TranscriptMarkdown = memo(function TranscriptMarkdown({ source, streaming = false }: { source: string; streaming?: boolean }) {
  const wasStreamed = useRef(streaming);
  useLayoutEffect(() => { if (streaming) wasStreamed.current = true; }, [streaming]);
  if (!source) return null;
  return <Suspense fallback={<span className="wb-transcript-markdown-fallback">{source}</span>}>
    {streaming || wasStreamed.current ? <StreamingBody source={source} streaming={streaming} /> : <RenderedBlock source={source} />}
  </Suspense>;
});
