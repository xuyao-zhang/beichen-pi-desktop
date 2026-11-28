import { Fragment, memo, useEffect, useState } from "react";
import type { SyntaxToken } from "./syntaxHighlight";

type SyntaxModule = typeof import("./syntaxHighlight");
type Tokenize = (line: string, language: string | undefined) => SyntaxToken[];

let pending: Promise<SyntaxModule> | undefined;
let loaded: SyntaxModule | undefined;

/** Loads the tokenizer on first use so it stays out of the initial render bundle. */
export function useSyntaxModule() {
  const [module, setModule] = useState(loaded);
  useEffect(() => {
    if (module) return;
    let live = true;
    void (pending ??= import("./syntaxHighlight")).then((value) => {
      loaded = value;
      if (live) setModule(value);
    });
    return () => { live = false; };
  }, [module]);
  return module;
}

/** Renders text with token spans; the concatenated text content is always identical to the input. */
export const SyntaxText = memo(function SyntaxText({ text, language, tokenize }: { text: string; language?: string; tokenize?: Tokenize }) {
  if (!language || !tokenize || !text) return <>{text}</>;
  return <>{text.split("\n").map((line, lineIndex) => (
    <Fragment key={lineIndex}>
      {lineIndex ? "\n" : null}
      {tokenize(line, language).map((token, index) => token.type
        ? <span key={index} className={`wb-syn-${token.type}`}>{token.text}</span>
        : <Fragment key={index}>{token.text}</Fragment>)}
    </Fragment>
  ))}</>;
});
