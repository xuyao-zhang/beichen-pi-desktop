import {
  Children, isValidElement, lazy, Suspense, useEffect, useMemo, useRef, useState,
  type ReactNode,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy } from "lucide-react";
import { usePreference } from "./settings/usePreferences.ts";
import { SyntaxText } from "./SyntaxText";
import { syntaxLanguage, tokenizeBlock } from "./syntaxHighlight";
import {
  MATH_DISPLAY_LANG, MATH_INLINE_PREFIX, MATH_INLINE_SUFFIX, preprocessMarkdown,
} from "./markdown/preprocess";
import { openFileReference, parseFileReference, splitFileReferences, type FileReference } from "./markdown/fileReferences";
import "./markdownBlocks.css";
import "./markdown/markdownRich.css";

const LazyMath = lazy(() => import("./markdown/MathRenderer"));
const LazyMermaid = lazy(() => import("./markdown/MermaidDiagram"));

const textOf = (node: ReactNode): string => typeof node === "string" ? node : typeof node === "number" ? String(node)
  : Array.isArray(node) ? node.map(textOf).join("") : isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : "";

function FileRefButton({
  fileRef,
  locale,
  onOpenFile,
}: {
  fileRef: FileReference;
  locale: "zh" | "en";
  onOpenFile?: (ref: FileReference) => void;
}) {
  const location = fileRef.line ? `${fileRef.path}:${fileRef.line}${fileRef.column ? `:${fileRef.column}` : ""}` : fileRef.path;
  const label = locale === "zh" ? `打开文件 ${location}` : `Open file ${location}`;
  return (
    <button
      type="button"
      className="wb-file-ref"
      data-find-include="true"
      data-file-path={fileRef.path}
      data-file-line={fileRef.line}
      title={label}
      aria-label={label}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        openFileReference(fileRef, onOpenFile);
      }}
    >
      {fileRef.raw}
    </button>
  );
}

function decorateTextNodes(
  children: ReactNode,
  locale: "zh" | "en",
  onOpenFile?: (ref: FileReference) => void,
): ReactNode {
  return Children.map(children, (child, index) => {
    if (typeof child !== "string") return child;
    const parts = splitFileReferences(child);
    if (parts.length === 1 && parts[0].kind === "text") return child;
    return parts.map((part, partIdx) =>
      part.kind === "text"
        ? part.text
        : <FileRefButton key={`f-${index}-${partIdx}`} fileRef={part.ref} locale={locale} onOpenFile={onOpenFile} />,
    );
  });
}

/** A fenced code block: a 32 px header with the language and a Copy button, then the code (design direction §3.7). */
function CodeBlock({ children }: { children: ReactNode }) {
  const [locale] = usePreference("general.locale");
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const code = Children.toArray(children).find(isValidElement) as { props: { className?: string; children?: ReactNode } } | undefined;
  const language = /language-([\w+#.-]+)/i.exec(code?.props.className ?? "")?.[1]?.toLowerCase();

  if (language === MATH_DISPLAY_LANG) {
    const tex = textOf(code?.props.children).replace(/\n$/, "");
    return (
      <Suspense fallback={<div className="wb-math-block">{tex}</div>}>
        <LazyMath tex={tex} display />
      </Suspense>
    );
  }

  if (language === "mermaid") {
    const diagramSource = textOf(code?.props.children).replace(/\n$/, "");
    return (
      <Suspense fallback={<div className="wb-code-block"><pre>{children}</pre></div>}>
        <LazyMermaid code={diagramSource} />
      </Suspense>
    );
  }

  const label = copied ? (locale === "zh" ? "已复制" : "Copied") : (locale === "zh" ? "复制" : "Copy");
  const copy = () => {
    const source = textOf(code?.props.children).replace(/\n$/, "");
    void navigator.clipboard.writeText(source).then(() => {
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1500);
    }, () => undefined);
  };
  return (
    <div className="wb-code-block">
      <div className="wb-code-header">
        <span className="wb-code-lang">{language ?? ""}</span>
        <button type="button" className="wb-code-copy" onClick={copy} aria-label={locale === "zh" ? "复制代码" : "Copy code"}>
          {copied ? <Check size={14} aria-hidden="true" className="wb-code-copied" /> : <Copy size={14} aria-hidden="true" />}
          <span aria-live="polite">{label}</span>
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  );
}

export interface MarkdownRendererProps {
  children: string;
  streaming?: boolean;
  onOpenFile?: (ref: FileReference) => void;
}

export default function MarkdownRenderer({ children, streaming = false, onOpenFile }: MarkdownRendererProps) {
  const [locale] = usePreference("general.locale");
  const prepared = useMemo(() => preprocessMarkdown(children, streaming), [children, streaming]);

  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ href, children: label }) => <a href={href} target="_blank" rel="noopener noreferrer">{label}</a>,
        pre: ({ children: block }) => <CodeBlock>{block}</CodeBlock>,
        table: ({ children: rows }) => <div className="wb-table-wrap"><table>{rows}</table></div>,
        p: ({ children: body }) => <p>{decorateTextNodes(body, locale, onOpenFile)}</p>,
        li: ({ children: body }) => <li>{decorateTextNodes(body, locale, onOpenFile)}</li>,
        td: ({ children: body, style, align }) => <td style={style} align={align}>{decorateTextNodes(body, locale, onOpenFile)}</td>,
        code: ({ className, children: source }) => {
          const raw = typeof source === "string" ? source : textOf(source);
          if (!className && raw.startsWith(MATH_INLINE_PREFIX) && raw.endsWith(MATH_INLINE_SUFFIX)) {
            const tex = raw.slice(MATH_INLINE_PREFIX.length, -MATH_INLINE_SUFFIX.length);
            return (
              <Suspense fallback={<code className="inline-code">{tex}</code>}>
                <LazyMath tex={tex} display={false} />
              </Suspense>
            );
          }
          if (!className) {
            const fileRef = parseFileReference(raw);
            if (fileRef) {
              return <FileRefButton fileRef={fileRef} locale={locale} onOpenFile={onOpenFile} />;
            }
          }
          const language = className ? syntaxLanguage(className) : undefined;
          return <code className={className || "inline-code"} data-language={language}>
            {language && typeof source === "string" ? <SyntaxText text={source} language={language} tokenize={tokenizeBlock} /> : source}
          </code>;
        },
      }}
    >
      {prepared}
    </ReactMarkdown>
  );
}
