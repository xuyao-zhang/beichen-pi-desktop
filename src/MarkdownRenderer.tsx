import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export default function MarkdownRenderer({ children }: { children: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ href, children: label }) => <a href={href} target="_blank" rel="noopener noreferrer">{label}</a>,
        code: ({ className, children: source }) => <code className={className || "inline-code"}>{source}</code>,
      }}
    >
      {children}
    </ReactMarkdown>
  );
}
