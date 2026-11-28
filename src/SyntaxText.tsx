import { Fragment, memo, useMemo } from "react";
import type { SyntaxToken } from "./syntaxHighlight";

type TokenizeBlock = (text: string, language: string | undefined) => SyntaxToken[][];

/** Renders text with token spans; the concatenated text content is always identical to the input. */
export const SyntaxText = memo(function SyntaxText({ text, language, tokenize }: { text: string; language?: string; tokenize?: TokenizeBlock }) {
  const lines = useMemo(() => language && tokenize && text ? tokenize(text, language) : undefined, [language, text, tokenize]);
  if (!lines) return <>{text}</>;
  return <>{lines.map((tokens, lineIndex) => (
    <Fragment key={lineIndex}>
      {lineIndex ? "\n" : null}
      {tokens.map((token, index) => token.type
        ? <span key={index} className={`wb-syn-${token.type}`}>{token.text}</span>
        : <Fragment key={index}>{token.text}</Fragment>)}
    </Fragment>
  ))}</>;
});
