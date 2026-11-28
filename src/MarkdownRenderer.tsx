import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { SyntaxText } from "./SyntaxText";
import { syntaxLanguage, tokenizeBlock } from "./syntaxHighlight";

export default function MarkdownRenderer({ children }: { children: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ href, children: label }) => <a href={href} target="_blank" rel="noopener noreferrer">{label}</a>,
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
