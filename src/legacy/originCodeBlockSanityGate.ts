/**
 * Deterministic sanity gate for generated code blocks (shadow
 * prototype, 2026-12-23 code level-up lane).
 *
 * Measurement on 24 unseen synthetic answers showed the existing
 * deterministic layer (fence extraction + equivalence-target
 * classification) detects none of the mechanical failure types a
 * generated answer can carry: unclosed fences, empty blocks,
 * leftover placeholders, and bracket imbalance from truncation.
 * Those failures are silent — the answer looks complete while the
 * code cannot run. This module detects exactly those types with
 * no model call, so it can run in shadow (record only) before any
 * enforcement decision. It deliberately does NOT judge semantics:
 * undefined variables, wrong logic, and equivalence drops remain
 * the cross-route verifier's job.
 *
 * Fail-open posture: this module only reports findings. Wiring,
 * regeneration, and user-facing wording are separate decisions.
 * False positives are the worst outcome (2026-12-24 external
 * review: 39/47 everyday clean answers flagged), so every scanner
 * rule below prefers missing a defect over flagging valid code:
 * language aliases are normalised, non-code blocks (markdown,
 * diff, log, mermaid, plain text) get structural checks only, and
 * strings/comments/regex/JSX text/shell patterns are masked with
 * language-specific rules before brackets are counted.
 */

export type OriginCodeBlockSanityFindingKind =
  | "unclosed-fence"
  | "empty-block"
  | "placeholder-left"
  | "bracket-imbalance"
  | "truncated-tail";

export interface OriginCodeBlockSanityFinding {
  kind: OriginCodeBlockSanityFindingKind;
  /** 0-based block index, or null for whole-answer findings. */
  blockIndex: number | null;
}

/**
 * Placeholder words are case-sensitive: `Todo`, `.todo-list`, and
 * `Todo()` are everyday identifiers, only shouting TODO/FIXME in
 * code or a comment is a leftover. Commented-out omissions
 * (`// ...`, `# ... existing code ...`, `// 省略`) are leftovers
 * too; an ellipsis with explanatory text after it is not.
 */
const PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /(?<![A-Za-z0-9_$])(?:TODO|FIXME)(?![A-Za-z0-9_$])/,
  /実装してください|ここに実装|後で実装|省略します|（省略）|\(省略\)/,
  /your[_-]?code[_-]?here/i,
  /(?:\/\/|#|--|<!--|\/\*|\*)\s*(?:\.\.\.|…)\s*(?:(?:existing|rest|remaining|previous|other)\s+(?:code|implementation)\s*)?(?:\.\.\.|…)?\s*(?:\*\/|-->)?[ \t]*$/m,
  /(?:\/\/|#|--|<!--|\/\*)\s*(?:the\s+)?(?:existing|remaining|previous|rest of(?: the)?)\s+(?:code|implementation)(?:\s+here)?\s*(?:\.\.\.|…)?\s*(?:\*\/|-->)?[ \t]*$/im,
  /(?:\/\/|#|--|<!--|\/\*)\s*(?:以下|ここから|残り|その他|既存の?コードは?)?\s*省略\s*(?:します|しました|です|。)?\s*(?:\*\/|-->)?[ \t]*$/m,
];

/** Fence info-string aliases (`typescript`, `c#`, `golang`, ...). */
const LANG_ALIASES: Record<string, string> = {
  typescript: "ts", javascript: "js", mts: "ts", cts: "ts",
  mjs: "js", cjs: "js", tsx: "tsx", jsx: "jsx",
  golang: "go", csharp: "cs", "c#": "cs", "c++": "cpp", cxx: "cpp",
  "objective-c": "objc", objc: "objc", python3: "python", py: "python",
  pyi: "pyi", rb: "ruby", rs: "rust", kt: "kotlin", kts: "kotlin",
  sh: "bash", zsh: "bash", shell: "bash", shellscript: "bash",
  ps: "powershell", ps1: "powershell", pwsh: "powershell",
  yml: "yaml", markdown: "md", plaintext: "text", txt: "text",
  patch: "diff", console: "log", output: "log", htm: "html",
  xml: "html", svg: "html", vue: "html", svelte: "html",
  postgres: "sql", postgresql: "sql", mysql: "sql", sqlite: "sql",
  scss: "css", less: "css", sass: "css",
};

function normalizeLang(raw: string): string {
  const cleaned = raw.toLowerCase().replace(/^language-/, "").replace(/^\{|\}$/g, "");
  return LANG_ALIASES[cleaned] ?? cleaned;
}

/** Blocks that are not code: only fence/emptiness structure counts. */
const NON_CODE_LANGS = new Set([
  "md", "text", "diff", "log", "mermaid", "csv", "tsv", "ini",
  "env", "gitignore", "dockerignore",
]);
const HASH_COMMENT_LANGS = new Set([
  "", "python", "pyi", "ruby", "bash", "yaml", "toml", "perl",
  "r", "powershell", "php", "makefile", "dockerfile",
]);
const SLASH_COMMENT_LANGS = new Set([
  "", "ts", "tsx", "js", "jsx", "java", "c", "h", "cpp", "cs", "go",
  "rust", "swift", "kotlin", "php", "scala", "css", "dart", "groovy",
  "sql", "jsonc", "objc",
]);
const REGEX_LANGS = new Set(["", "ts", "tsx", "js", "jsx"]);
const SHELL_LANGS = new Set(["bash"]);
const JSX_LANGS = new Set(["tsx", "jsx"]);
/** Block comments nest in these languages. */
const NESTED_COMMENT_LANGS = new Set(["rust", "kotlin", "swift", "scala"]);

type EscapeRule = "backslash" | "double" | "none" | "bash-double" | "powershell";

/**
 * Masks string literals (and optionally comments / regex literals
 * / JSX text) with spaces, preserving length and newlines, so
 * brackets and placeholder words inside text do not false-positive.
 * `unterminated` reports an unclosed string or block/HTML comment.
 * Template literals keep their `${...}` interpolation as code
 * (recursively masked), only the literal text is blanked.
 */
function maskCode(
  code: string,
  lang: string,
  maskComments: boolean,
): { masked: string; unterminated: boolean } {
  const out: string[] = [];
  let unterminated = false;
  let i = 0;
  const blank = (from: number, to: number) => {
    for (let j = from; j < to; j += 1) out.push(code[j] === "\n" ? "\n" : " ");
  };
  const emitComment = (from: number, to: number) => {
    if (maskComments) blank(from, to);
    else out.push(...code.slice(from, to));
  };
  /** Blank a literal's interior, keeping its delimiters visible. */
  const emitLiteral = (from: number, to: number, closed: boolean) => {
    if (to - from <= 2) {
      out.push(...code.slice(from, to));
      return;
    }
    out.push(code[from]);
    blank(from + 1, to - 1);
    out.push(closed ? code[to - 1] : code[to - 1] === "\n" ? "\n" : " ");
  };
  const lastSignificant = (): string => {
    for (let j = out.length - 1; j >= 0; j -= 1) {
      if (!/\s/.test(out[j])) return out[j];
    }
    return "";
  };
  const lastWord = (): string => {
    const tail = out.join("").match(/([A-Za-z_$][\w$]*)\s*$/);
    return tail ? tail[1] : "";
  };

  /** Scan a quoted literal starting at `start`; returns end + closed. */
  const scanQuoted = (
    start: number,
    quote: string,
    escape: EscapeRule,
    multiline: boolean,
  ): { stop: number; closed: boolean } => {
    let j = start + quote.length;
    while (j < code.length) {
      const c = code[j];
      if (escape === "backslash" && c === "\\") { j += 2; continue; }
      if (escape === "bash-double" && c === "\\" && /[$`"\\\n]/.test(code[j + 1] ?? "")) { j += 2; continue; }
      if (escape === "powershell" && c === "`") { j += 2; continue; }
      if (code.startsWith(quote, j)) {
        if (escape === "double" && code.startsWith(quote, j + quote.length)) {
          j += quote.length * 2;
          continue;
        }
        return { stop: j + quote.length, closed: true };
      }
      if (c === "\n" && !multiline) return { stop: j, closed: false };
      j += 1;
    }
    return { stop: code.length, closed: false };
  };

  const consumeQuoted = (quote: string, escape: EscapeRule, multiline: boolean) => {
    const { stop, closed } = scanQuoted(i, quote, escape, multiline);
    if (!closed) unterminated = true;
    emitLiteral(i, stop, closed);
    i = stop;
  };

  /** JS/TS template literal: blank text, keep `${...}` as code. */
  const consumeTemplate = () => {
    out.push("`");
    i += 1;
    let textStart = i;
    while (i < code.length) {
      if (code[i] === "\\") { i += 2; continue; }
      if (code[i] === "`") {
        blank(textStart, i);
        out.push("`");
        i += 1;
        return;
      }
      if (code[i] === "$" && code[i + 1] === "{") {
        blank(textStart, i);
        out.push("$", "{");
        i += 2;
        scanRange(true);
        if (code[i] === "}") { out.push("}"); i += 1; }
        textStart = i;
        continue;
      }
      i += 1;
    }
    blank(textStart, i);
    unterminated = true;
  };

  /**
   * JSX/HTML element: tag markup stays visible (so a trailing
   * `</div>` or `/>` reads as complete), attribute strings are
   * masked, `{...}` expressions stay code, and text children
   * (apostrophes in "Don't worry", stray brackets) are blanked.
   * An unclosed element is NOT flagged: snippets legitimately
   * show a lone opening tag, and false positives cost more.
   */
  const consumeJsxElement = (): boolean => {
    const open = code.slice(i).match(/^<([A-Za-z][\w.-]*)(\s|\/?>)/);
    const fragment = code.startsWith("<>", i);
    if (!open && !fragment) return false;
    // `<T,>` / `<T extends ...>` are generics, not elements.
    if (open && /^<[A-Za-z][\w.-]*\s*(,|extends\b)/.test(code.slice(i))) return false;
    if (fragment) {
      out.push("<", ">");
      i += 2;
    } else {
      const tagEnd = i + 1 + (open as RegExpMatchArray)[1].length;
      out.push(...code.slice(i, tagEnd));
      i = tagEnd;
      // Attributes up to `>` or `/>`.
      while (i < code.length) {
        const c = code[i];
        if (c === "/" && code[i + 1] === ">") { out.push("/", ">"); i += 2; return true; }
        if (c === ">") { out.push(">"); i += 1; break; }
        if (c === '"' || c === "'") { consumeQuoted(c, "none", true); continue; }
        if (c === "{") {
          out.push("{"); i += 1;
          scanRange(true);
          if (code[i] === "}") { out.push("}"); i += 1; }
          continue;
        }
        if (c === "<" || c === ";") return true; // not really a tag; bail out
        out.push(c);
        i += 1;
      }
      if (i >= code.length) return true;
    }
    // Children until the matching close (nesting via recursion).
    while (i < code.length) {
      if (code.startsWith("</>", i)) { out.push("<", "/", ">"); i += 3; return true; }
      if (/^<\/[A-Za-z][\w.-]*\s*>/.test(code.slice(i))) {
        const close = (code.slice(i).match(/^<\/[A-Za-z][\w.-]*\s*>/) as RegExpMatchArray)[0];
        out.push(...close);
        i += close.length;
        return true;
      }
      if (code[i] === "<" && /[A-Za-z>]/.test(code[i + 1] ?? "")) {
        if (consumeJsxElement()) continue;
      }
      if (code[i] === "{") {
        out.push("{"); i += 1;
        scanRange(true);
        if (code[i] === "}") { out.push("}"); i += 1; }
        continue;
      }
      // Text run up to the next tag or expression.
      const start = i;
      while (i < code.length && code[i] !== "<" && code[i] !== "{") i += 1;
      if (i === start) { out.push(code[i]); i += 1; }
      else blank(start, i);
    }
    return true;
  };

  /**
   * Main scan. With `stopAtBrace`, returns at the `}` that closes
   * the enclosing template interpolation / JSX expression.
   */
  const scanRange = (stopAtBrace: boolean) => {
    let braceDepth = 0;
    while (i < code.length) {
      const ch = code[i];
      const next = code[i + 1] ?? "";
      if (stopAtBrace && ch === "}" && braceDepth === 0) return;
      if (ch === "{") braceDepth += 1;
      if (ch === "}") braceDepth -= 1;

      // PowerShell block comment <# ... #>
      if (lang === "powershell" && code.startsWith("<#", i)) {
        const end = code.indexOf("#>", i + 2);
        const stop = end === -1 ? code.length : end + 2;
        if (end === -1) unterminated = true;
        emitComment(i, stop);
        i = stop;
        continue;
      }
      // Block comment /* ... */ (nested where the language nests).
      if (ch === "/" && next === "*" && SLASH_COMMENT_LANGS.has(lang)) {
        let stop = code.length;
        let closed = false;
        if (NESTED_COMMENT_LANGS.has(lang)) {
          let depth = 0;
          let j = i;
          while (j < code.length) {
            if (code.startsWith("/*", j)) { depth += 1; j += 2; }
            else if (code.startsWith("*/", j)) {
              depth -= 1; j += 2;
              if (depth === 0) { stop = j; closed = true; break; }
            } else j += 1;
          }
        } else {
          const end = code.indexOf("*/", i + 2);
          if (end !== -1) { stop = end + 2; closed = true; }
        }
        if (!closed) unterminated = true;
        emitComment(i, stop);
        i = stop;
        continue;
      }
      // HTML comment <!-- ... -->
      if (
        code.startsWith("<!--", i) &&
        (lang === "html" || JSX_LANGS.has(lang) || lang === "")
      ) {
        const end = code.indexOf("-->", i + 4);
        const stop = end === -1 ? code.length : end + 3;
        if (end === -1) unterminated = true;
        emitComment(i, stop);
        i = stop;
        continue;
      }
      // Line comments, only where the language actually has them:
      // `//` is floor division in Python, `#` is an id selector in
      // CSS and a length/parameter expansion in shell (`${#arr[@]}`,
      // `$#`), so shell/yaml `#` needs a word boundary before it.
      const hashBoundary =
        i === 0 || /[\s;|&()]/.test(code[i - 1]);
      if (
        (ch === "/" && next === "/" && SLASH_COMMENT_LANGS.has(lang)) ||
        (ch === "#" && HASH_COMMENT_LANGS.has(lang) &&
          (!(SHELL_LANGS.has(lang) || lang === "yaml" || lang === "") || hashBoundary)) ||
        (lang === "sql" && code.startsWith("--", i) && /[\s(]/.test(code[i + 2] ?? " "))
      ) {
        const end = code.indexOf("\n", i);
        const stop = end === -1 ? code.length : end;
        emitComment(i, stop);
        i = stop;
        continue;
      }
      // Bash heredoc body: text, not code.
      if (SHELL_LANGS.has(lang) && code.startsWith("<<", i) && next !== "<") {
        const heredoc = code.slice(i).match(/^<<-?\s*(['"]?)([A-Za-z_][\w]*)\1[^\n]*\n/);
        if (heredoc) {
          const marker = heredoc[2];
          const bodyStart = i + heredoc[0].length;
          const closeAt = code.indexOf(`\n${marker}`, bodyStart);
          const stop = closeAt === -1 ? code.length : closeAt + 1 + marker.length;
          out.push(...code.slice(i, bodyStart));
          blank(bodyStart, stop);
          i = stop;
          continue;
        }
      }
      // Prefixed literals: Rust raw/byte, C# verbatim/raw, C++
      // raw, Python r/b/f, SQL E/N, bash $'...', PowerShell here-strings.
      if (/[A-Za-z$@]/.test(ch)) {
        const rest = code.slice(i);
        let handled = true;
        if (lang === "rust" && /^(?:r|br)#+"/.test(rest)) {
          const hashes = (rest.match(/^(?:r|br)(#+)"/) as RegExpMatchArray)[1];
          const opener = rest.indexOf('"') + 1;
          const closer = `"${hashes}`;
          const end = code.indexOf(closer, i + opener);
          const stop = end === -1 ? code.length : end + closer.length;
          if (end === -1) unterminated = true;
          emitLiteral(i, stop, end !== -1);
          i = stop;
        } else if (lang === "rust" && /^r"/.test(rest)) {
          const end = code.indexOf('"', i + 2);
          const stop = end === -1 ? code.length : end + 1;
          if (end === -1) unterminated = true;
          emitLiteral(i, stop, end !== -1);
          i = stop;
        } else if (lang === "cs" && /^[$@]{0,2}"/.test(rest) && rest.includes('"')) {
          const prefix = (rest.match(/^[$@]{0,2}/) as RegExpMatchArray)[0];
          const quoteAt = i + prefix.length;
          const quotes = (code.slice(quoteAt).match(/^"+/) as RegExpMatchArray)[0].length;
          if (quotes >= 3) {
            // C# raw string """...""" (no escapes).
            const closer = '"'.repeat(quotes);
            const end = code.indexOf(closer, quoteAt + quotes);
            const stop = end === -1 ? code.length : end + quotes;
            if (end === -1) unterminated = true;
            emitLiteral(i, stop, end !== -1);
            i = stop;
          } else if (prefix.includes("@")) {
            // Verbatim @"...": "" escapes, backslash is literal.
            const { stop, closed } = scanQuoted(quoteAt, '"', "double", true);
            if (!closed) unterminated = true;
            emitLiteral(i, stop, closed);
            i = stop;
          } else handled = false;
        } else if ((lang === "cpp" || lang === "c") && /^(?:u8|u|U|L)?R"([^()\s\\]{0,16})\(/.test(rest)) {
          const delim = (rest.match(/^(?:u8|u|U|L)?R"([^()\s\\]{0,16})\(/) as RegExpMatchArray)[1];
          const closer = `)${delim}"`;
          const end = code.indexOf(closer, i);
          const stop = end === -1 ? code.length : end + closer.length;
          if (end === -1) unterminated = true;
          emitLiteral(i, stop, end !== -1);
          i = stop;
        } else if ((lang === "python" || lang === "pyi") && /^[rbfuRBFU]{1,2}['"]/.test(rest)) {
          const prefix = (rest.match(/^[rbfuRBFU]{1,2}/) as RegExpMatchArray)[0];
          const quote = code[i + prefix.length];
          const triple = code.startsWith(quote.repeat(3), i + prefix.length);
          const { stop, closed } = scanQuoted(
            i + prefix.length,
            triple ? quote.repeat(3) : quote,
            /r/i.test(prefix) ? "none" : "backslash",
            triple,
          );
          if (!closed) unterminated = true;
          emitLiteral(i, stop, closed);
          i = stop;
        } else if (lang === "sql" && /^[eEnNbBxX]'/.test(rest)) {
          const escape: EscapeRule = /^[eE]/.test(rest) ? "backslash" : "double";
          const { stop, closed } = scanQuoted(i + 1, "'", escape, true);
          if (!closed) unterminated = true;
          emitLiteral(i, stop, closed);
          i = stop;
        } else if (SHELL_LANGS.has(lang) && /^\$'/.test(rest)) {
          const { stop, closed } = scanQuoted(i + 1, "'", "backslash", true);
          if (!closed) unterminated = true;
          emitLiteral(i, stop, closed);
          i = stop;
        } else if (lang === "powershell" && /^@(['"])[ \t]*\n/.test(rest)) {
          const quote = rest[1];
          const closer = `\n${quote}@`;
          const end = code.indexOf(closer, i);
          const stop = end === -1 ? code.length : end + closer.length;
          if (end === -1) unterminated = true;
          emitLiteral(i, stop, end !== -1);
          i = stop;
        } else handled = false;
        if (handled) continue;
      }
      // SQL dollar-quoted string $$...$$ / $tag$...$tag$
      if (lang === "sql" && ch === "$") {
        const dollar = code.slice(i).match(/^\$[A-Za-z_][\w]*\$|^\$\$/);
        if (dollar) {
          const end = code.indexOf(dollar[0], i + dollar[0].length);
          const stop = end === -1 ? code.length : end + dollar[0].length;
          if (end === -1) unterminated = true;
          emitLiteral(i, stop, end !== -1);
          i = stop;
          continue;
        }
      }
      // JSX/HTML element (text children are not code).
      if (
        ch === "<" &&
        (JSX_LANGS.has(lang) || lang === "html") &&
        /[A-Za-z>]/.test(next)
      ) {
        const prev = lastSignificant();
        const jsxAllowed =
          lang === "html" ||
          prev === "" ||
          "(,=:[!&|?{;".includes(prev) ||
          code.slice(Math.max(0, i - 2), i) === "=>" ||
          /^(?:return|case|default|yield)$/.test(lastWord());
        if (jsxAllowed && consumeJsxElement()) continue;
      }
      // String / char literals.
      if (ch === '"' || ch === "'" || ch === "`") {
        // Apostrophes that are not string delimiters: contractions
        // (Don't), C++ digit separators (1'000), Rust lifetimes
        // ('a, 'static — a char literal is exactly one unit).
        if (ch === "'") {
          const prev = code[i - 1] ?? "";
          if (/[A-Za-z]/.test(prev) && /[A-Za-z]/.test(next)) {
            out.push(ch); i += 1; continue;
          }
          if (/\d/.test(prev) && /\d/.test(next)) {
            out.push(ch); i += 1; continue;
          }
          if (
            lang === "rust" &&
            /^'[A-Za-z_][\w]*/.test(code.slice(i)) &&
            !/^'(?:\\.|[^\\'])'/.test(code.slice(i))
          ) {
            out.push(ch); i += 1; continue;
          }
        }
        if (ch === "`" && REGEX_LANGS.has(lang)) { consumeTemplate(); continue; }
        const triple =
          (ch === '"' || ch === "'") &&
          code.startsWith(ch.repeat(3), i) &&
          ["python", "pyi", "java", "kotlin", "swift", "scala", "groovy", "cs"].includes(lang)
            ? ch.repeat(3)
            : null;
        if (triple) { consumeQuoted(triple, lang === "cs" ? "none" : "backslash", true); continue; }
        if (ch === "`") {
          // Go raw string / SQL identifier / shell command
          // substitution: backslash never escapes the backtick
          // (shell allows \` inside, handled by bash-double-ish rule).
          consumeQuoted("`", SHELL_LANGS.has(lang) ? "bash-double" : "none", true);
          continue;
        }
        let escape: EscapeRule = "backslash";
        let multiline = false;
        if (SHELL_LANGS.has(lang)) {
          escape = ch === "'" ? "none" : "bash-double";
          multiline = ch === '"';
        } else if (lang === "sql") {
          escape = "double"; multiline = true;
        } else if (lang === "powershell") {
          escape = ch === "'" ? "double" : "powershell";
          multiline = ch === '"';
        } else if (lang === "python" || lang === "pyi") {
          multiline = false;
        } else if (lang === "html") {
          escape = "none"; multiline = true;
        }
        consumeQuoted(ch, escape, multiline);
        continue;
      }
      // Regex literal (JS/TS only): `/` where a value cannot precede
      // it. Division (`x / 2`, `) / 2`) and JSX closing tags
      // (`</div>`, `</>`) keep the slash as an operator/markup.
      if (ch === "/" && REGEX_LANGS.has(lang)) {
        const prev = lastSignificant();
        const regexAllowed =
          !(prev === "<" && /[A-Za-z>]/.test(next)) &&
          (prev === "" ||
            "(,=:[!&|?{;+-*%<>^~".includes(prev) ||
            /^(?:return|typeof|case|in|of|new|delete|void|do|else|yield|await)$/.test(lastWord()));
        if (regexAllowed && next !== "/" && next !== "*") {
          let j = i + 1;
          let inClass = false;
          let closed = false;
          while (j < code.length && code[j] !== "\n") {
            if (code[j] === "\\") { j += 2; continue; }
            if (code[j] === "[") inClass = true;
            else if (code[j] === "]") inClass = false;
            else if (code[j] === "/" && !inClass) { closed = true; break; }
            j += 1;
          }
          if (closed && j > i + 1) {
            let stop = j + 1;
            while (stop < code.length && /[a-z]/i.test(code[stop])) stop += 1;
            blank(i, stop);
            i = stop;
            continue;
          }
        }
      }
      out.push(ch);
      i += 1;
    }
  };
  scanRange(false);
  return { masked: out.join(""), unterminated };
}

/**
 * Shell `case` pattern terminators `a)` are not bracket closers.
 * Runs on already-masked code (strings/comments blanked, so a
 * `case` inside a string cannot trigger it), tracks nesting
 * depth, and handles same-line branches
 * (`case $x in a) ...;; b) ...;; esac`).
 */
function maskShellCasePatterns(masked: string): string {
  const chars = masked.split("");
  interface CaseContext { stage: "subject" | "pattern" | "body"; parenDepth: number }
  const stack: CaseContext[] = [];
  let i = 0;
  const blankAt = (j: number) => { if (chars[j] !== "\n") chars[j] = " "; };
  const wordAt = (j: number): string => {
    const match = masked.slice(j).match(/^[A-Za-z_][\w]*/);
    return match ? match[0] : "";
  };
  const prevSignificant = (j: number): string => {
    for (let k = j - 1; k >= 0; k -= 1) {
      if (!/\s/.test(chars[k])) return chars[k];
    }
    return "";
  };
  while (i < masked.length) {
    const top = stack[stack.length - 1];
    const word = /[A-Za-z_]/.test(masked[i]) && !/[\w]/.test(masked[i - 1] ?? "")
      ? wordAt(i)
      : "";
    if (top?.stage === "pattern") {
      if (/\s/.test(masked[i])) { i += 1; continue; }
      if (word === "esac") { stack.pop(); i += 4; continue; }
      // Consume the whole pattern up to its `)` terminator
      // (extglob `+(a|b)` nests one level).
      let depth = 0;
      while (i < masked.length) {
        const c = masked[i];
        if (c === "(") depth += 1;
        if (c === ")") {
          if (depth === 0) { blankAt(i); i += 1; break; }
          depth -= 1;
        }
        blankAt(i);
        i += 1;
      }
      top.stage = "body";
      top.parenDepth = 0;
      continue;
    }
    if (word === "case") {
      const prev = prevSignificant(i);
      const prevWordMatch = masked.slice(0, i).match(/([A-Za-z_][\w]*)\s*$/);
      const prevWord = prevWordMatch ? prevWordMatch[1] : "";
      if (
        prev === "" || ";|&({".includes(prev) ||
        /^(?:then|do|else|elif)$/.test(prevWord)
      ) {
        stack.push({ stage: "subject", parenDepth: 0 });
      }
      i += 4;
      continue;
    }
    if (top?.stage === "subject") {
      if (masked[i] === "(") top.parenDepth += 1;
      if (masked[i] === ")") top.parenDepth -= 1;
      if (word === "in" && top.parenDepth <= 0) {
        top.stage = "pattern";
        i += 2;
        continue;
      }
      i += Math.max(1, word.length);
      continue;
    }
    if (top?.stage === "body") {
      if (masked[i] === "(") top.parenDepth += 1;
      else if (masked[i] === ")" && top.parenDepth > 0) top.parenDepth -= 1;
      else if (top.parenDepth === 0 && masked.startsWith(";;&", i)) {
        top.stage = "pattern"; i += 3; continue;
      } else if (top.parenDepth === 0 && (masked.startsWith(";;", i) || masked.startsWith(";&", i))) {
        top.stage = "pattern"; i += 2; continue;
      } else if (word === "esac" && top.parenDepth === 0) {
        stack.pop(); i += 4; continue;
      }
    }
    i += Math.max(1, word.length);
  }
  return chars.join("");
}

function bracketImbalance(code: string, lang: string): boolean {
  const { masked, unterminated } = maskCode(code, lang, true);
  if (unterminated) return true;
  const prepared = SHELL_LANGS.has(lang) ? maskShellCasePatterns(masked) : masked;
  const stack: string[] = [];
  const pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  for (const ch of prepared) {
    if (ch === "(" || ch === "[" || ch === "{") stack.push(ch);
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (stack.pop() !== pairs[ch]) return true;
    }
  }
  return stack.length > 0;
}

/** Last meaningful line ends mid-expression: a truncation smell. */
function truncatedTail(code: string, lang: string): boolean {
  const { masked } = maskCode(code, lang, true);
  const lines = masked
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return false;
  const last = lines[lines.length - 1];
  // Complete endings that merely look like operators: closing or
  // self-closing tags (`</p>`, `</>`, `/>`, consecutive closers),
  // postfix ++/--, bare `return`, shell paths (`cp a .`,
  // `mkdir -p dist/`), background `&`, case terminator `;;`.
  if (/(?:<\/?[A-Za-z][^>]*>|<\/>|\/>)$/.test(last)) return false;
  if (/(?:\+\+|--)$/.test(last)) return false;
  if (SHELL_LANGS.has(lang) && /(?:[./&]|;;|;&)$/.test(last)) return false;
  if (/(?:=>|==|===|!=|!==|>=|<=|&&|\|\||\+=|-=|\*=|\/=|%=|\*\*|\?\?|\?\.)$/.test(last)) return true;
  if (/->$/.test(last) && lang !== "html") return true;
  if (/[\w)\]]\.$/.test(last) && !/\.\.\.$/.test(last) && !SHELL_LANGS.has(lang)) return true;
  if (/\s\/$/.test(last) && !SHELL_LANGS.has(lang)) return true;
  if (/\s\?$/.test(last)) return true;
  if (/[+\-*/%=&|^~,([{]$/.test(last)) return true;
  if (/\\$/.test(last) && (SHELL_LANGS.has(lang) || lang === "python" || lang === "ruby")) return true;
  return /\b(?:const|let|var|function|class|import|export|from|new|typeof|instanceof|await|yield|throw|def|lambda)$/.test(last);
}

interface ParsedBlock { lang: string; code: string }

/**
 * Line-based fence parsing (CommonMark): a closing fence must use
 * the same character and be at least as long as the opening one,
 * so a four-backtick block can contain triple-backtick examples;
 * tilde fences are recognised; a backtick fence whose info string
 * itself contains a backtick is not a fence at all.
 */
function parseBlocks(answerText: string): { blocks: ParsedBlock[]; unclosed: boolean } {
  const blocks: ParsedBlock[] = [];
  let open: { char: string; length: number; lang: string; lines: string[] } | null = null;
  for (const line of answerText.split("\n")) {
    const fence = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (open === null) {
      if (fence && !(fence[1][0] === "`" && fence[2].includes("`"))) {
        open = {
          char: fence[1][0],
          length: fence[1].length,
          lang: normalizeLang(fence[2].trim().split(/\s+/)[0] ?? ""),
          lines: [],
        };
      }
      continue;
    }
    if (
      fence &&
      fence[1][0] === open.char &&
      fence[1].length >= open.length &&
      fence[2].trim() === ""
    ) {
      blocks.push({ lang: open.lang, code: open.lines.join("\n") });
      open = null;
    } else {
      open.lines.push(line);
    }
  }
  if (open !== null) {
    blocks.push({ lang: open.lang, code: open.lines.join("\n") });
    return { blocks, unclosed: true };
  }
  return { blocks, unclosed: false };
}

/**
 * `...` bodies are idiomatic in Python Protocol / @overload /
 * @abstractmethod stubs (and .pyi files), and `f(...)` is a valid
 * Ellipsis argument in Python, a variadic in C/C++, and argument
 * forwarding in Ruby — only flag them where they are placeholders.
 */
function placeholderLeft(code: string, lang: string): boolean {
  const { masked } = maskCode(code, lang, false);
  if (PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(masked))) return true;
  const pythonStubContext =
    lang === "pyi" ||
    ((lang === "python") &&
      /\bProtocol\b|@overload\b|@abstractmethod\b/.test(masked));
  if (!pythonStubContext && /^\s*\.\.\.\s*$/m.test(masked)) return true;
  if (
    !["python", "pyi", "c", "cpp", "h", "ruby"].includes(lang) &&
    /\(\s*\.\.\.\s*\)/.test(masked)
  ) return true;
  return false;
}

export function inspectOriginCodeBlockSanity(answerText: string): {
  findings: OriginCodeBlockSanityFinding[];
  blockCount: number;
} {
  const findings: OriginCodeBlockSanityFinding[] = [];
  const { blocks, unclosed } = parseBlocks(answerText);
  if (unclosed) {
    findings.push({ kind: "unclosed-fence", blockIndex: null });
  }
  blocks.forEach(({ lang, code }, blockIndex) => {
    if (code.trim().length === 0) {
      findings.push({ kind: "empty-block", blockIndex });
      return;
    }
    // Non-code blocks (markdown/diff/log/mermaid/text) contain
    // brackets and TODO words as content, not as code defects.
    if (NON_CODE_LANGS.has(lang)) return;
    // Placeholder words count in comments/code, not inside strings
    // (a "TODOリスト" label is a feature name, not a leftover).
    if (placeholderLeft(code, lang)) {
      findings.push({ kind: "placeholder-left", blockIndex });
    }
    if (bracketImbalance(code, lang)) {
      findings.push({ kind: "bracket-imbalance", blockIndex });
    } else if (truncatedTail(code, lang)) {
      findings.push({ kind: "truncated-tail", blockIndex });
    }
  });
  return { findings, blockCount: blocks.length };
}

/** Shadow wiring (2026-12-23): default OFF, ?codeGate=preview only. */
export function resolveCodeGateShadow(search: string): boolean {
  return new URLSearchParams(search).get("codeGate") === "preview";
}

export const CODE_GATE_SHADOW_STORAGE_KEY = "origin-code-gate-shadow-v1";

const SHADOW_COUNT_KEYS: readonly string[] = [
  "answers",
  "blocks",
  "unclosed-fence",
  "empty-block",
  "placeholder-left",
  "bracket-imbalance",
  "truncated-tail",
];

/**
 * Records counts only (never answer content) on-device when the
 * shadow flag is on. Fail-safe: storage errors are swallowed so
 * observation can never break delivery. A corrupted prior value
 * (`null`, `[]`, `"hi"`, `{"answers":"1"}`) resets to a clean
 * counter instead of spreading characters or concatenating
 * strings into the counts.
 */
export function recordCodeGateShadow(
  answerText: string,
  search: string,
  storage: Pick<Storage, "getItem" | "setItem"> | null,
): { recorded: boolean; findingKinds: OriginCodeBlockSanityFindingKind[] } {
  if (!resolveCodeGateShadow(search) || storage === null) {
    return { recorded: false, findingKinds: [] };
  }
  const { findings, blockCount } = inspectOriginCodeBlockSanity(answerText);
  const findingKinds = findings.map((finding) => finding.kind);
  try {
    const raw = storage.getItem(CODE_GATE_SHADOW_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    const next: Record<string, number> = {};
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      for (const key of SHADOW_COUNT_KEYS) {
        const value = (parsed as Record<string, unknown>)[key];
        if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
          next[key] = value;
        }
      }
    }
    next.answers = (next.answers ?? 0) + 1;
    next.blocks = (next.blocks ?? 0) + blockCount;
    for (const kind of findingKinds) next[kind] = (next[kind] ?? 0) + 1;
    storage.setItem(CODE_GATE_SHADOW_STORAGE_KEY, JSON.stringify(next));
    return { recorded: true, findingKinds };
  } catch {
    return { recorded: false, findingKinds };
  }
}
