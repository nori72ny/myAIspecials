/**
 * LaTeX → plain-text normalization (Q17-01).
 *
 * Production finding: a compound-interest answer from the model
 * route carried raw LaTeX ("[ \text{将来価値}=1,000,000 × (1+0.03)^5
 * = … ]") and the client's Markdown renderer does not render LaTeX,
 * so the notation reached the user as literal characters. Full math
 * rendering is out of scope; this module deterministically rewrites
 * LaTeX notation into the plain formula form the rest of ORIGIN
 * already uses (×, ÷, ^, √, （a）/（b）), at the output-side gate entry
 * of both chat routers, before every downstream gate sees the text.
 *
 * Conservative by construction:
 * - It acts only when the text carries a strong LaTeX signal
 *   (\[, \(, $$, \text, \frac, \times, \sqrt, ^{, _{, …). Ordinary
 *   text with stray backslashes (Windows paths, ¥ marks) is
 *   returned untouched.
 * - Code spans and fenced code blocks are never rewritten.
 * - Digits are never altered; only notation around them changes.
 * - Anything unrecognized degrades to its inner content rather than
 *   disappearing: an unknown \cmd{...} renders as {...} content, a
 *   bare unknown \cmd is dropped (it is notation, not prose).
 */

const LATEX_SIGNAL = /(\\\[|\\\(|\\\||\$\$|\\(?:text|mathrm|mathbf|textbf|textit|operatorname|frac|dfrac|tfrac|sqrt|times|div|cdot|leq|geq|neq|approx|pm|infty|pi|alpha|beta|gamma|theta|lambda|sigma|omega|Delta|Sigma|%|_)|[\^_]\{)/;

const SYMBOL_COMMANDS: Readonly<Record<string, string>> = {
  times: "×", div: "÷", cdot: "·", leq: "≤", geq: "≥", neq: "≠",
  approx: "≈", pm: "±", mp: "∓", infty: "∞", pi: "π",
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", theta: "θ",
  lambda: "λ", sigma: "σ", omega: "ω", Delta: "Δ", Sigma: "Σ",
  cdotp: "·", ldots: "…", cdots: "…", yen: "¥",
  "%": "%", "_": "_", "{": "{", "}": "}", "&": "&", "#": "#", "$": "$",
  ",": " ", ";": " ", ":": " ", "!": "", " ": " ",
  quad: " ", qquad: " ", displaystyle: "", left: "", right: "",
  big: "", Big: "", bigg: "", hline: "", noindent: "",
};

const WRAPPER_COMMANDS = new Set([
  "text", "mathrm", "mathbf", "textbf", "textit", "textsf", "texttt",
  "operatorname", "mbox", "boldsymbol", "bm", "displaystyle",
]);

/** Read a balanced {...} group starting at `start` (which must be '{'). */
function readBraced(text: string, start: number): { inner: string; next: number } | null {
  if (text[start] !== "{") return null;
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (ch === "\\") { i += 1; continue; }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return { inner: text.slice(start + 1, i), next: i + 1 };
    }
  }
  return null;
}

function isSimpleOperand(rendered: string): boolean {
  return /^[0-9A-Za-zπ∞.,%°]+$/.test(rendered.trim());
}

/** Render one LaTeX segment (delimiters already stripped) to plain text. */
function renderLatex(segment: string): string {
  let out = "";
  let i = 0;
  while (i < segment.length) {
    const ch = segment[i] as string;
    if (ch === "\\") {
      const rest = segment.slice(i + 1);
      const nameMatch = rest.match(/^[a-zA-Z]+/);
      const name = nameMatch ? nameMatch[0] : rest.charAt(0);
      const afterName = i + 1 + name.length;
      if (name === "frac" || name === "dfrac" || name === "tfrac") {
        const num = readBraced(segment, afterName);
        const den = num ? readBraced(segment, num.next) : null;
        if (num && den) {
          const n = renderLatex(num.inner).trim();
          const d = renderLatex(den.inner).trim();
          // A digit directly before or after the fraction would
          // fuse with it in plain text (\frac{10}{110}8% rendered
          // as "10/1108%", daily patrol 2026-12-23): parenthesise
          // the whole fraction so the boundary stays visible.
          const beforeDigit = /[0-9]$/.test(out);
          const afterDigit = /[0-9]/.test(segment[den.next] ?? "");
          const rendered = isSimpleOperand(n) && isSimpleOperand(d) ? `${n}/${d}` : `(${n})/(${d})`;
          out += beforeDigit || afterDigit ? `(${rendered})` : rendered;
          i = den.next;
          continue;
        }
        i = afterName;
        continue;
      }
      if (name === "sqrt") {
        const arg = readBraced(segment, afterName);
        if (arg) {
          const inner = renderLatex(arg.inner).trim();
          out += isSimpleOperand(inner) ? `√${inner}` : `√(${inner})`;
          i = arg.next;
          continue;
        }
        i = afterName;
        continue;
      }
      if (WRAPPER_COMMANDS.has(name)) {
        const arg = readBraced(segment, afterName);
        if (arg) {
          out += renderLatex(arg.inner);
          i = arg.next;
          continue;
        }
        i = afterName;
        continue;
      }
      if (name in SYMBOL_COMMANDS) {
        out += SYMBOL_COMMANDS[name];
        i = afterName;
        continue;
      }
      // Unknown command: keep a braced argument's content, drop the
      // command itself. Notation must not survive as literal text.
      const arg = readBraced(segment, afterName);
      if (arg) {
        out += renderLatex(arg.inner);
        i = arg.next;
        continue;
      }
      i = afterName;
      continue;
    }
    if (ch === "^" || ch === "_") {
      const braced = readBraced(segment, i + 1);
      if (braced) {
        const inner = renderLatex(braced.inner).trim();
        out += isSimpleOperand(inner) && inner.length <= 2 ? `${ch}${inner}` : `${ch}(${inner})`;
        i = braced.next;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "{") {
      const group = readBraced(segment, i);
      if (group) {
        out += renderLatex(group.inner);
        i = group.next;
        continue;
      }
      i += 1;
      continue;
    }
    if (ch === "}") { i += 1; continue; }
    if (ch === "~") { out += " "; i += 1; continue; }
    out += ch;
    i += 1;
  }
  return out;
}

/** Rewrite the non-code parts of a text. */
function normalizeSegment(text: string): string {
  let out = text;
  // Proper display / inline delimiters first.
  out = out.replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => renderLatex(inner).trim());
  out = out.replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner: string) => renderLatex(inner));
  out = out.replace(/\$\$([\s\S]*?)\$\$/g, (_m, inner: string) => renderLatex(inner).trim());
  out = out.replace(/\$([^$\n]*)\$/g, (whole, inner: string) =>
    /(\\|[\^_]\{)/.test(inner) ? renderLatex(inner) : whole);
  // Bare-bracket display form the models emit: [ \text{...} = ... ]
  out = out.replace(/\[([^\[\]\n]*\\[a-zA-Z]+[^\[\]\n]*)\]/g, (_m, inner: string) => renderLatex(inner).trim());
  // Any remaining bare LaTeX commands outside delimiters.
  if (/\\[a-zA-Z]+/.test(out) || /[\^_]\{/.test(out)) {
    out = renderLatex(out);
  }
  // Tidy the spacing the notation left behind (line-leading indent kept).
  out = out.split("\n").map((line) => {
    const indent = line.match(/^[ \t]*/)?.[0] ?? "";
    return indent + line.slice(indent.length).replace(/[ \t]{2,}/g, " ");
  }).join("\n");
  return out;
}

export function normalizeLatexToPlainText(text: string): string {
  if (!LATEX_SIGNAL.test(text)) return text;
  // Protect fenced code blocks and inline code spans.
  const parts = text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g);
  return parts
    .map((part, index) => (index % 2 === 1 ? part : normalizeSegment(part)))
    .join("");
}
