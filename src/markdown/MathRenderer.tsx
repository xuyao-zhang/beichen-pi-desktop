import { createElement, memo, useMemo, type ReactNode } from "react";
import { parseTexToMathNodes, type MathElementNode } from "./texToMathml";
import "./markdownRich.css";

function renderMathNode(node: MathElementNode | string, key: number): ReactNode {
  if (typeof node === "string") return node;
  const props: Record<string, unknown> = { key };
  if (node.attrs) {
    for (const [attr, value] of Object.entries(node.attrs)) {
      if (!attr.startsWith("data-")) props[attr] = value;
    }
  }
  const children = node.children?.map((child, idx) => renderMathNode(child, idx));
  return createElement(node.tag, props, children);
}

export interface MathRendererProps {
  tex: string;
  display?: boolean;
}

const MathRenderer = memo(function MathRenderer({ tex, display = false }: MathRendererProps) {
  const nodes = useMemo(() => parseTexToMathNodes(tex, display), [tex, display]);
  const mathElement = createElement(
    "math",
    {
      xmlns: "http://www.w3.org/1998/Math/MathML",
      display: display ? "block" : "inline",
      className: display ? "wb-math-el wb-math-el--block" : "wb-math-el",
    },
    nodes.map((node, index) => renderMathNode(node, index)),
  );

  if (display) {
    return (
      <div className="wb-math-block" role="math" aria-label={tex.trim()}>
        {mathElement}
      </div>
    );
  }
  return (
    <span className="wb-math-inline" role="math" aria-label={tex.trim()}>
      {mathElement}
    </span>
  );
});

export default MathRenderer;
