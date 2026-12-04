export interface MathElementNode {
  tag: string;
  attrs?: Record<string, string>;
  children?: (MathElementNode | string)[];
}

const GREEK: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ϵ", varepsilon: "ε",
  zeta: "ζ", eta: "η", theta: "θ", vartheta: "ϑ", iota: "ι", kappa: "κ",
  lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", omicron: "ο", pi: "π", varpi: "ϖ",
  rho: "ρ", varrho: "ϱ", sigma: "σ", varsigma: "ς", tau: "τ", upsilon: "υ",
  phi: "ϕ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π",
  Sigma: "Σ", Upsilon: "Υ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
};

const OPERATORS: Record<string, string> = {
  pm: "±", mp: "∓", times: "×", div: "÷", cdot: "·", cdots: "⋯", ldots: "…", dots: "…", vdots: "⋮", ddots: "⋱",
  neq: "≠", ne: "≠", le: "≤", leq: "≤", ge: "≥", geq: "≥", ll: "≪", gg: "≫",
  approx: "≈", equiv: "≡", sim: "∼", simeq: "≃", cong: "≅", propto: "∝",
  forall: "∀", exists: "∃", nexists: "∄", in: "∈", notin: "∉", ni: "∋",
  subset: "⊂", subseteq: "⊆", supset: "⊃", supseteq: "⊇", cup: "∪", cap: "∩", setminus: "∖",
  land: "∧", wedge: "∧", lor: "∨", vee: "∨", lnot: "¬", neg: "¬",
  implies: "⟹", iff: "⟺", to: "→", rightarrow: "→", leftarrow: "←", leftrightarrow: "↔",
  Rightarrow: "⇒", Leftarrow: "⇐", Leftrightarrow: "⇔", mapsto: "↦",
  circ: "∘", bullet: "•", star: "⋆", ast: "∗", oplus: "⊕", otimes: "⊗", odot: "⊙",
  perp: "⊥", parallel: "∥", mid: "∣", angle: "∠", triangle: "△",
  therefore: "∴", because: "∵", colon: ":",
  langle: "⟨", rangle: "⟩", lfloor: "⌊", rfloor: "⌋", lceil: "⌈", rceil: "⌉",
  "{": "{", "}": "}", "|": "‖", vert: "|", Vert: "‖", backslash: "\\",
};

const SYMBOLS_MI: Record<string, string> = {
  infty: "∞", partial: "∂", nabla: "∇", emptyset: "∅", varnothing: "∅",
  hbar: "ℏ", ell: "ℓ", wp: "℘", Re: "ℜ", Im: "ℑ", aleph: "ℵ", prime: "′", degree: "°",
};

const BIG_OPS: Record<string, { glyph: string; movableLimits?: boolean }> = {
  sum: { glyph: "∑" },
  prod: { glyph: "∏" },
  coprod: { glyph: "∐" },
  int: { glyph: "∫", movableLimits: false },
  iint: { glyph: "∬", movableLimits: false },
  iiint: { glyph: "∭", movableLimits: false },
  oint: { glyph: "∮", movableLimits: false },
  bigcup: { glyph: "⋃" },
  bigcap: { glyph: "⋂" },
  bigoplus: { glyph: "⨁" },
  bigotimes: { glyph: "⨂" },
  bigvee: { glyph: "⋁" },
  bigwedge: { glyph: "⋀" },
};

const TEXT_LIMIT_OPS = new Set(["lim", "limsup", "liminf", "max", "min", "sup", "inf", "argmax", "argmin", "det", "gcd", "Pr"]);

const FUNCTIONS = new Set([
  "sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan",
  "sinh", "cosh", "tanh", "coth", "log", "ln", "lg", "exp", "dim", "arg", "deg", "ker", "hom", "mod", "bmod", "pmod",
]);

const ACCENTS: Record<string, { glyph: string; under?: boolean }> = {
  hat: { glyph: "^" },
  widehat: { glyph: "^" },
  bar: { glyph: "¯" },
  overline: { glyph: "¯" },
  underline: { glyph: "_", under: true },
  vec: { glyph: "→" },
  tilde: { glyph: "~" },
  widetilde: { glyph: "~" },
  dot: { glyph: "˙" },
  ddot: { glyph: "¨" },
  check: { glyph: "ˇ" },
  acute: { glyph: "´" },
  grave: { glyph: "`" },
  breve: { glyph: "˘" },
};

const SPACES: Record<string, string> = {
  ",": "0.167em", ":": "0.222em", ";": "0.278em", "!": "-0.167em",
  " ": "0.25em", quad: "1em", qquad: "2em", enspace: "0.5em", thinspace: "0.167em",
};

const BLACKBOARD: Record<string, string> = {
  A: "𝔸", B: "𝔹", C: "ℂ", D: "𝔻", E: "𝔼", F: "𝔽", G: "𝔾", H: "ℍ", I: "𝕀", J: "𝕁",
  K: "𝕂", L: "𝕃", M: "𝕄", N: "ℕ", O: "𝕆", P: "ℙ", Q: "ℚ", R: "ℝ", S: "𝕊", T: "𝕋",
  U: "𝕌", V: "𝕍", W: "𝕎", X: "𝕏", Y: "𝕐", Z: "ℤ",
};

const MATRIX_FENCES: Record<string, [string, string]> = {
  pmatrix: ["(", ")"],
  bmatrix: ["[", "]"],
  Bmatrix: ["{", "}"],
  vmatrix: ["|", "|"],
  Vmatrix: ["‖", "‖"],
  cases: ["{", ""],
  matrix: ["", ""],
  smallmatrix: ["", ""],
  aligned: ["", ""],
  align: ["", ""],
  "align*": ["", ""],
  gathered: ["", ""],
  gather: ["", ""],
  array: ["", ""],
};

const el = (tag: string, children?: (MathElementNode | string)[], attrs?: Record<string, string>): MathElementNode =>
  attrs && Object.keys(attrs).length ? { tag, attrs, children } : { tag, children };

function wrapRow(nodes: MathElementNode[]): MathElementNode {
  if (nodes.length === 0) return el("mrow", []);
  if (nodes.length === 1) return nodes[0];
  return el("mrow", nodes);
}

class TexParser {
  private pos = 0;
  private readonly input: string;
  private readonly display: boolean;
  private readonly len: number;
  constructor(input: string, display: boolean) {
    this.input = input;
    this.display = display;
    this.len = input.length;
  }

  parseAll(): MathElementNode[] {
    return this.parseSequence();
  }

  private skipSpace() {
    while (this.pos < this.len && /\s/.test(this.input[this.pos])) this.pos++;
  }

  private peek(): string {
    return this.pos < this.len ? this.input[this.pos] : "";
  }

  private readCommand(): string {
    // Assumes current char is '\'
    this.pos++;
    if (this.pos >= this.len) return "";
    const ch = this.input[this.pos];
    if (!/[a-zA-Z]/.test(ch)) {
      this.pos++;
      return ch;
    }
    const start = this.pos;
    while (this.pos < this.len && /[a-zA-Z*]/.test(this.input[this.pos])) {
      this.pos++;
      if (this.input[this.pos - 1] === "*") break;
    }
    return this.input.slice(start, this.pos);
  }

  private readRawGroup(): string {
    this.skipSpace();
    if (this.peek() !== "{") {
      if (this.pos < this.len) return this.input[this.pos++];
      return "";
    }
    this.pos++;
    let depth = 1;
    const start = this.pos;
    while (this.pos < this.len && depth > 0) {
      const ch = this.input[this.pos++];
      if (ch === "\\" && this.pos < this.len) { this.pos++; continue; }
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    return this.input.slice(start, depth === 0 ? this.pos - 1 : this.pos);
  }

  private readOptionalBracket(): MathElementNode | null {
    this.skipSpace();
    if (this.peek() !== "[") return null;
    this.pos++;
    const nodes = this.parseSequence("]");
    if (this.peek() === "]") this.pos++;
    return wrapRow(nodes);
  }

  private readAtom(): MathElementNode {
    this.skipSpace();
    if (this.pos >= this.len) return el("mrow", []);
    const ch = this.peek();
    if (ch === "{") {
      this.pos++;
      const nodes = this.parseSequence("}");
      if (this.peek() === "}") this.pos++;
      return wrapRow(nodes);
    }
    if (ch === "\\") {
      return this.parseCommand();
    }
    if (/[0-9]/.test(ch)) {
      const start = this.pos;
      while (this.pos < this.len && /[0-9.]/.test(this.input[this.pos])) this.pos++;
      return el("mn", [this.input.slice(start, this.pos)]);
    }
    if (/[a-zA-Z]/.test(ch)) {
      this.pos++;
      return el("mi", [ch]);
    }
    this.pos++;
    const op = ch === "-" ? "−" : ch === "*" ? "∗" : ch;
    return el("mo", [op]);
  }

  private parseSequence(stopChar?: string, stopEnv?: string): MathElementNode[] {
    const out: MathElementNode[] = [];
    while (this.pos < this.len) {
      this.skipSpace();
      if (this.pos >= this.len) break;
      const ch = this.peek();
      if (stopChar && ch === stopChar) break;
      if (stopEnv && this.input.startsWith(`\\end{${stopEnv}}`, this.pos)) break;
      if (stopChar === "cell" && (ch === "&" || this.input.startsWith("\\\\", this.pos) || this.input.startsWith("\\end{", this.pos))) {
        break;
      }
      if (stopChar === "\\right" && this.input.startsWith("\\right", this.pos)) break;
      if (ch === "}") { this.pos++; break; }

      // Handle script modifiers ^ and _ attached to previous atom (or empty base).
      if (ch === "^" || ch === "_") {
        const base = out.pop() ?? el("mrow", []);
        out.push(this.parseScripts(base));
        continue;
      }

      let atom = this.readAtom();
      // Attach trailing superscripts / subscripts / primes.
      this.skipSpace();
      if (this.peek() === "'" || this.peek() === "^" || this.peek() === "_") {
        atom = this.parseScripts(atom);
      }
      out.push(atom);
    }
    return out;
  }

  private parseScripts(base: MathElementNode): MathElementNode {
    let sub: MathElementNode | undefined;
    let sup: MathElementNode | undefined;
    const isUnderOver =
      this.display &&
      ((base.tag === "mo" && base.attrs?.["data-limits"] === "true") ||
        (base.tag === "mi" && base.attrs?.["data-limits"] === "true"));

    while (this.pos < this.len) {
      this.skipSpace();
      const ch = this.peek();
      if (ch === "'") {
        let primes = "";
        while (this.peek() === "'") { primes += "′"; this.pos++; }
        const pNode = el("mo", [primes]);
        sup = sup ? el("mrow", [sup, pNode]) : pNode;
      } else if (ch === "^") {
        this.pos++;
        sup = this.readAtom();
      } else if (ch === "_") {
        this.pos++;
        sub = this.readAtom();
      } else {
        break;
      }
    }

    if (sub && sup) return el(isUnderOver ? "munderover" : "msubsup", [base, sub, sup]);
    if (sub) return el(isUnderOver ? "munder" : "msub", [base, sub]);
    if (sup) return el(isUnderOver ? "mover" : "msup", [base, sup]);
    return base;
  }

  private parseDelimiterToken(): string {
    this.skipSpace();
    if (this.pos >= this.len) return "";
    if (this.peek() === "\\") {
      const cmd = this.readCommand();
      if (cmd === ".") return "";
      return OPERATORS[cmd] ?? cmd;
    }
    const ch = this.input[this.pos++];
    return ch === "." ? "" : ch;
  }

  private parseEnvironment(env: string): MathElementNode {
    // Consume optional column spec for \begin{array}{cc}
    if (env === "array") {
      this.skipSpace();
      if (this.peek() === "{") this.readRawGroup();
    }
    const rows: MathElementNode[] = [];
    while (this.pos < this.len) {
      this.skipSpace();
      if (this.input.startsWith(`\\end{${env}}`, this.pos)) {
        this.pos += env.length + 6;
        break;
      }
      const cells: MathElementNode[] = [];
      while (this.pos < this.len) {
        const cellNodes = this.parseSequence("cell", env);
        cells.push(el("mtd", cellNodes.length ? [wrapRow(cellNodes)] : []));
        this.skipSpace();
        if (this.peek() === "&") {
          this.pos++;
          continue;
        }
        break;
      }
      rows.push(el("mtr", cells));
      this.skipSpace();
      if (this.input.startsWith("\\\\", this.pos)) {
        this.pos += 2;
        // Skip optional spacing argument like \\[4pt]
        this.skipSpace();
        if (this.peek() === "[") {
          while (this.pos < this.len && this.input[this.pos] !== "]") this.pos++;
          if (this.peek() === "]") this.pos++;
        }
      } else if (this.input.startsWith(`\\end{${env}}`, this.pos)) {
        this.pos += env.length + 6;
        break;
      } else if (this.pos >= this.len) {
        break;
      } else {
        // Safety progress for malformed input
        this.pos++;
      }
    }
    const table = el("mtable", rows, env === "cases" ? { columnalign: "left left" } : undefined);
    const fences = MATRIX_FENCES[env];
    if (!fences || (!fences[0] && !fences[1])) return table;
    const parts: MathElementNode[] = [];
    if (fences[0]) parts.push(el("mo", [fences[0]], { stretchy: "true", fence: "true" }));
    parts.push(table);
    if (fences[1]) parts.push(el("mo", [fences[1]], { stretchy: "true", fence: "true" }));
    return el("mrow", parts);
  }

  private parseCommand(): MathElementNode {
    const cmd = this.readCommand();
    if (!cmd) return el("mrow", []);

    if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac" || cmd === "cfrac") {
      const num = this.readAtom();
      const den = this.readAtom();
      return el("mfrac", [num, den]);
    }
    if (cmd === "binom" || cmd === "dbinom" || cmd === "tbinom") {
      const top = this.readAtom();
      const bot = this.readAtom();
      return el("mrow", [
        el("mo", ["("], { stretchy: "true", fence: "true" }),
        el("mfrac", [top, bot], { linethickness: "0" }),
        el("mo", [")"], { stretchy: "true", fence: "true" }),
      ]);
    }
    if (cmd === "sqrt") {
      const index = this.readOptionalBracket();
      const radicand = this.readAtom();
      return index ? el("mroot", [radicand, index]) : el("msqrt", [radicand]);
    }
    if (cmd === "left") {
      const open = this.parseDelimiterToken();
      const inner = this.parseSequence("\\right");
      let close = "";
      if (this.input.startsWith("\\right", this.pos)) {
        this.pos += 6;
        close = this.parseDelimiterToken();
      }
      const parts: MathElementNode[] = [];
      if (open) parts.push(el("mo", [open], { stretchy: "true", fence: "true" }));
      parts.push(...inner);
      if (close) parts.push(el("mo", [close], { stretchy: "true", fence: "true" }));
      return el("mrow", parts);
    }
    if (cmd === "right") {
      const close = this.parseDelimiterToken();
      return close ? el("mo", [close], { stretchy: "true", fence: "true" }) : el("mrow", []);
    }
    if (cmd === "begin") {
      const env = this.readRawGroup().trim();
      return this.parseEnvironment(env);
    }
    if (cmd === "text" || cmd === "textrm" || cmd === "mbox" || cmd === "hbox") {
      const txt = this.readRawGroup();
      return el("mtext", [txt]);
    }
    if (cmd === "textbf") {
      return el("mtext", [this.readRawGroup()], { mathvariant: "bold" });
    }
    if (cmd === "mathrm" || cmd === "operatorname") {
      return el("mi", [this.readRawGroup()], { mathvariant: "normal" });
    }
    if (cmd === "mathbf" || cmd === "boldsymbol" || cmd === "bm") {
      const arg = this.readAtom();
      return arg.tag === "mi" || arg.tag === "mn"
        ? el(arg.tag, arg.children, { ...arg.attrs, mathvariant: "bold" })
        : el("mrow", [arg], { mathvariant: "bold" });
    }
    if (cmd === "mathit") {
      const arg = this.readAtom();
      return el("mrow", [arg], { mathvariant: "italic" });
    }
    if (cmd === "mathbb") {
      const raw = this.readRawGroup();
      const mapped = [...raw].map((c) => BLACKBOARD[c] ?? c).join("");
      return el("mi", [mapped], { mathvariant: "normal" });
    }
    if (cmd === "mathcal" || cmd === "mathsf" || cmd === "mathtt") {
      const raw = this.readRawGroup();
      const variant = cmd === "mathcal" ? "script" : cmd === "mathsf" ? "sans-serif" : "monospace";
      return el("mi", [raw], { mathvariant: variant });
    }
    if (cmd in ACCENTS) {
      const spec = ACCENTS[cmd];
      const base = this.readAtom();
      return el(spec.under ? "munder" : "mover", [base, el("mo", [spec.glyph], { stretchy: "true" })], { accent: "true" });
    }
    if (cmd === "limits" || cmd === "nolimits" || cmd === "displaystyle" || cmd === "textstyle" || cmd === "scriptstyle") {
      return el("mrow", []);
    }
    if (cmd === "not") {
      const next = this.readAtom();
      if (next.tag === "mo" && next.children?.[0] === "=") return el("mo", ["≠"]);
      if (next.tag === "mo" && next.children?.[0] === "∈") return el("mo", ["∉"]);
      return el("mrow", [el("mo", ["¬"]), next]);
    }
    if (cmd in SPACES) {
      return el("mspace", [], { width: SPACES[cmd] });
    }
    if (cmd in BIG_OPS) {
      const spec = BIG_OPS[cmd];
      return el("mo", [spec.glyph], {
        largeop: "true",
        ...(spec.movableLimits === false ? {} : { "data-limits": "true" }),
      });
    }
    if (TEXT_LIMIT_OPS.has(cmd)) {
      return el("mi", [cmd], { mathvariant: "normal", "data-limits": "true" });
    }
    if (FUNCTIONS.has(cmd)) {
      return el("mi", [cmd], { mathvariant: "normal" });
    }
    if (cmd in GREEK) {
      return el("mi", [GREEK[cmd]]);
    }
    if (cmd in SYMBOLS_MI) {
      return el("mi", [SYMBOLS_MI[cmd]], { mathvariant: "normal" });
    }
    if (cmd in OPERATORS) {
      return el("mo", [OPERATORS[cmd]]);
    }
    if (cmd === "%") return el("mo", ["%"]);
    if (cmd === "&") return el("mo", ["&"]);
    if (cmd === "$") return el("mo", ["$"]);
    if (cmd === "_") return el("mo", ["_"]);
    if (cmd === "#") return el("mo", ["#"]);

    // Graceful fallback for unknown TeX commands: render readable text without throwing.
    return el("mi", [cmd], { mathvariant: "normal" });
  }
}

export function parseTexToMathNodes(tex: string, display = false): MathElementNode[] {
  try {
    return new TexParser(tex.trim(), display).parseAll();
  } catch {
    return [el("mtext", [tex])];
  }
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function serializeNode(node: MathElementNode | string): string {
  if (typeof node === "string") return escapeXml(node);
  const attrs = node.attrs
    ? Object.entries(node.attrs)
        .filter(([k]) => !k.startsWith("data-"))
        .map(([k, v]) => ` ${k}="${escapeXml(v)}"`)
        .join("")
    : "";
  const children = node.children?.map(serializeNode).join("") ?? "";
  return children ? `<${node.tag}${attrs}>${children}</${node.tag}>` : `<${node.tag}${attrs}/>`;
}

export function texToMathML(tex: string, display = false): string {
  const nodes = parseTexToMathNodes(tex, display);
  const inner = nodes.map(serializeNode).join("");
  return `<math xmlns="http://www.w3.org/1998/Math/MathML" display="${display ? "block" : "inline"}">${inner}</math>`;
}
