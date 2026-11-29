import { Children, isValidElement, useEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy } from "lucide-react";
import { usePreference } from "./settings/usePreferences.ts";
import { SyntaxText } from "./SyntaxText";
import { syntaxLanguage, tokenizeBlock } from "./syntaxHighlight";
import "./markdownBlocks.css";

const textOf = (node: ReactNode): string => typeof node === "string" ? node : typeof node === "number" ? String(node)
  : Array.isArray(node) ? node.map(textOf).join("") : isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : "";

/** A fenced code block: a 32 px header with the language and a Copy button, then the code (design direction §3.7). */
function CodeBlock({ children }: { children: ReactNode }) {
  const [locale] = usePreference("general.locale");
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const code = Children.toArray(children).find(isValidElement) as { props: { className?: string; children?: ReactNode } } | undefined;
  const language = /language-([\w+#.-]+)/i.exec(code?.props.className ?? "")?.[1]?.toLowerCase();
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

export default function MarkdownRenderer({ children }: { children: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ href, children: label }) => <a href={href} target="_blank" rel="noopener noreferrer">{label}</a>,
        pre: ({ children: block }) => <CodeBlock>{block}</CodeBlock>,
        table: ({ children: rows }) => <div className="wb-table-wrap"><table>{rows}</table></div>,
        code: ({ className, children: source }) => {
          const language = className ? syntaxLanguage(className) : undefined;
          return <code className={className || "inline-code"} data-language={language}>
            {language && typeof source === "string" ? <SyntaxText text={source} language={language} tokenize={tokenizeBlock} /> : source}
          </code>;
        },
      }}
    >
      {children}
    </ReactMarkdown>
  );
}
