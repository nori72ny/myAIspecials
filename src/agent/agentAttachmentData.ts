/**
 * Deterministic data layer for agent attachment steps (agent
 * file-input foundation, F2; design AGENT_FILE_INPUT_DESIGN_2026-11-18
 * §3.2, §3.3, §3.5, §4.1).
 *
 * Everything in this module is a pure function of the attachment
 * texts: the reader tool, the analyzer tool and the /plan handler all
 * derive the same profile, the same chunk list and the same expected
 * key set from the same input, so the coverage verification compares
 * the model's output against exactly the yardstick the reader
 * published — never against a second, divergent computation. No model
 * is consulted here and nothing is logged; file bodies flow through
 * these functions only inside the server.
 *
 * Chunking (design §4.1): at most 3,500 chars of data per chunk,
 * boundaries on row / paragraph breaks only. A single row or paragraph
 * longer than the cap forms its own chunk whole — a line is never cut
 * in the middle to satisfy the cap, because a cut row is a lost row
 * for coverage purposes. The primary table's chunks additionally
 * pack rows only up to an estimated-output budget
 * (AGENT_ATTACHMENT_PRIMARY_TABLE_CHUNK_MAX_ESTIMATED_OUTPUT_TOKENS —
 * Basel failure diagnosis 2026-11-26, 案A revised; see the constant).
 */

export const AGENT_ATTACHMENT_CHUNK_MAX_CHARS = 3_500;
/** Primary-table chunk estimated-output budget, in tokens (Basel
 * failure diagnosis 2026-11-26, 案A as revised the same day): the
 * primary table's chunks pack rows only while the summed
 * ESTIMATED analyzer output for the chunk stays within this
 * budget (see estimatePrimaryTableRowOutputTokens for the
 * estimator). The constraint this serves is the completion
 * budget the execution plan allows each analyzer call: the
 * smallest budget across task types is 2,400 tokens
 * (originCompletionTokenBudget's default), and the gpt-oss
 * models spend reasoning out of the same budget (案B lowers the
 * reasoning effort, it does not separate the budgets). The
 * Basel main table's rows are short, so the character cap alone
 * packed 42 rows into chunk 0 — and that chunk's minimal correct
 * output alone needs ~2,043 tokens of the 2,400, leaving ~350
 * for reasoning; the body came back empty and the run died on
 * its first analyzer call. Packing to half the minimum budget
 * (1,200 estimated tokens) leaves the other half for reasoning
 * and for model verbosity the estimator cannot foresee.
 *
 * The flat 20-row cap this replaces sized every primary table
 * by the Basel row shape: on a narrow-row table (~41 chars per
 * row, ~32 estimated output tokens per row) it packed 20 rows
 * where the character rule packs ~85, so a 1,200-row set needed
 * 60 chunks and a 2,100-row set 105 — both over the 48-chunk
 * run ceiling and refused at plan time, a capability regression
 * on mid-size tables the character rule had always accepted.
 * The estimated-output rule tracks the actual constraint: the
 * Basel shape (short rows whose output is dominated by the
 * schema's field names, ~49 actual tokens per row, ~54
 * estimated) packs 22 rows per chunk, while the narrow shape
 * packs ~37 — close to its per-row output size, not to the
 * Basel row count. Only the primary table — the first
 * key-bearing table, the one the coverage yardstick anchors
 * on — is budgeted: reference tables keep the character rule
 * exactly, and the yardstick (expected keys, aggregates) is
 * computed from the full parse either way, so coverage meaning
 * is unchanged; only the packing changes. */
export const AGENT_ATTACHMENT_PRIMARY_TABLE_CHUNK_MAX_ESTIMATED_OUTPUT_TOKENS = 1_200;
/** Estimated value length, in chars, charged for an output
 * column the input table does not carry (a derived column the
 * output schema demands, e.g. a classification code): the
 * values such columns take are short codes or labels, and 12
 * chars covers the observed shapes (EL/BL codes are 3) with
 * margin that also absorbs JSON spacing the model may add. */
const AGENT_ATTACHMENT_DERIVED_OUTPUT_VALUE_CHARS = 12;
/** Analyzer segment size: one step processes at most this many chunks,
 * one sequential model call per chunk. Lowered from 4 to 2 after the
 * AGORA timeout (2026-11-23, run-4aaf8df2): a 4-chunk segment ran
 * ~104s in production — about 87% of the 120s function limit — so
 * one provider timeout plus its retry wait could not fit inside the
 * step at all. At 2 chunks a step runs at roughly 50s, leaving room
 * for one timeout and its retry inside the same step. Diagnosis:
 * AGENT_AGORA_PROVIDER_TIMEOUT_DIAGNOSIS_2026-11-23. The 4-chunk
 * value it replaces had been kept after the ALE wave-1 measurement
 * (2026-11-21), when an 8-chunk segment failed deterministically
 * with PROVIDER_RATE_LIMITED while a 4-chunk segment completed;
 * the 4-chunk segment was then measured to complete, but only just
 * inside the function limit, which the AGORA timeout exposed. */
export const AGENT_ATTACHMENT_MAX_CHUNKS_PER_STEP = 2;
export const AGENT_ATTACHMENT_MAX_CHUNKS_PER_RUN = 48;
/** Goal-derived analyzer instruction cap (design §3.3): the fixed
 * template plus this stays within the 1,700-char instruction pin. */
export const AGENT_ATTACHMENT_INSTRUCTION_MAX_CHARS = 800;
export const AGENT_ATTACHMENT_INSTRUCTION_TOTAL_MAX_CHARS = 1_700;

/**
 * A goal section heading that opens the deliverable specification:
 * a markdown heading naming the outputs, or a bare label line of
 * the same words. The vocabulary is the goal's own — English ALE
 * briefs write "Required Outputs", Japanese briefs write 成果物／
 * 出力仕様 — and the match is deliberately narrow (a heading or a
 * line starting with the label), so a prose mention of an output
 * never opens a "section".
 */
const OUTPUT_SECTION_LABEL_PATTERN = /^(?:required\s+outputs?|deliverables|output\s+files|成果物|出力仕様|出力要件)/i;
const OUTPUT_SECTION_KEYWORD_PATTERN = /required\s+outputs?|deliverables|output\s+files|成果物|出力仕様|出力要件/i;
const MARKDOWN_HEADING_PATTERN = /^#{1,6}\s/;

function outputSectionStart(lines: readonly string[]): number {
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const stripped = line.replace(/^#{1,6}\s+/, '').trim();
    if (OUTPUT_SECTION_LABEL_PATTERN.test(stripped)) return index;
    if (MARKDOWN_HEADING_PATTERN.test(line) && OUTPUT_SECTION_KEYWORD_PATTERN.test(line)) return index;
  }
  return -1;
}

/** Whole lines of `lines` that fit `budget`, in order; when even
 * the first line exceeds the budget it is hard-sliced, so the
 * result is empty only when the budget is. */
function fillInstructionLines(lines: readonly string[], budget: number): string {
  if (budget <= 0 || lines.length === 0) return '';
  let taken = '';
  for (const line of lines) {
    const candidate = taken.length === 0 ? line : `${taken}\n${line}`;
    if (candidate.length > budget) break;
    taken = candidate;
  }
  if (taken.length === 0) return (lines[0] ?? '').slice(0, budget);
  return taken;
}

/**
 * Clips a goal text to an instruction budget WITHOUT losing the
 * deliverable specification (failure diagnosis 2026-11-24, 対策2).
 * The plain head slice this replaces cut the Basel goal at exactly
 * 800 chars — inside its "Visible Inputs" list, before the
 * "Required Outputs" section — so no analyzer call ever saw the
 * required columns, the EL/BL code ranges or the BIA fields: the
 * task's operative requirements were dropped at plan time, before
 * any model ran. When the goal carries an outputs section, the
 * clip keeps the goal's opening lines plus that section and
 * squeezes the middle: the section is filled first with up to
 * seven eighths of the budget — it is the part whose loss the
 * diagnosis measured — and the prefix (preamble, title, goal
 * statement, the inputs list) takes what remains, at least the
 * reserved eighth when the section is short. Both parts fill
 * whole-line by whole-line so nothing is cut mid-token. A goal
 * with no outputs section, or one that fits the budget, keeps
 * the previous behavior exactly.
 */
export function clipAgentAttachmentInstruction(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  const lines = text.split('\n');
  const sectionStart = outputSectionStart(lines);
  if (sectionStart < 0) return text.slice(0, maxChars);
  let sectionEnd = lines.length;
  for (let index = sectionStart + 1; index < lines.length; index += 1) {
    if (MARKDOWN_HEADING_PATTERN.test(lines[index])) {
      sectionEnd = index;
      break;
    }
  }
  const prefixLines = lines.slice(0, sectionStart);
  const sectionLines = lines.slice(sectionStart, sectionEnd);
  const prefixFloor = Math.min(prefixLines.join('\n').length, Math.floor(maxChars / 8));
  const sectionTaken = fillInstructionLines(sectionLines, maxChars - prefixFloor);
  const prefixBudget = maxChars - sectionTaken.length - (sectionTaken.length > 0 ? 1 : 0);
  const prefixTaken = fillInstructionLines(prefixLines, prefixBudget);
  return prefixTaken.length > 0 ? `${prefixTaken}\n${sectionTaken}` : sectionTaken;
}

export type AgentAttachmentDataInput = { name: string; text: string };

export type AgentDataFileProfile = {
  name: string;
  kind: 'table' | 'prose';
  charCount: number;
  /** Table files: header cells, data-row count, and the detected key /
   * numeric columns. Prose files carry none of these. */
  header?: string[];
  rowCount?: number;
  keyColumn?: string;
  numericColumns?: string[];
};

export type AgentDataChunk = {
  /** Global chunk index across the whole set, in file order. */
  index: number;
  fileName: string;
  text: string;
  /**
   * Primary-table chunks only (Basel segment-2 fix, diagnosis
   * AGENT_BASEL_SEGMENT2_COVERAGE_DIAGNOSIS_2026-11-23 案2): the key
   * values of the rows packed into this chunk, in row order, and the
   * per-numeric-column sums over those rows. Annotated at view build
   * from the same parse that produced the chunk text, so the
   * analyzer verifies a step's output against exactly the rows that
   * step was shown — never against a second, divergent computation.
   */
  rowKeys?: string[];
  numericSums?: Record<string, number>;
  /**
   * Primary-table chunks only: the chunk's total estimated
   * output tokens — the sum of the per-row estimates the packing
   * budget already computes (estimatePrimaryTableRowOutputTokens).
   * The budget preflight (adjudication 2026-11-29) reads it to
   * price a chunk's answer before any call is made; chunks the
   * packing did not estimate (every non-primary chunk) carry
   * nothing and keep their previous shape.
   */
  estimatedOutputTokens?: number;
  /**
   * Page context (F11, base-factor audit 2026-11-29): when the
   * chunk's file carries `=== Page N ===` markers, the page in
   * effect at this chunk's first line, annotated at view build
   * from the file's own text. Locations resolved from the chunk
   * (deterministic seeds) can then be stated as page numbers —
   * the form audit goals require — instead of chunk/line
   * positions. Absent when the file has no markers, and every
   * consumer falls back to the previous location shape.
   */
  startPage?: number;
};

/** One `=== Page N ===` separator line of a paged text file. */
export const AGENT_DATA_PAGE_MARKER_PATTERN = /^===\s*Page\s+(\d+)\s*===\s*$/;

function agentDataPageMarkerValue(line: string): number | null {
  const match = AGENT_DATA_PAGE_MARKER_PATTERN.exec(line.trim());
  if (!match) return null;
  const page = Number(match[1]);
  return Number.isSafeInteger(page) && page > 0 ? page : null;
}

/**
 * Annotate a file's chunks with the page in effect at each
 * chunk's first line (F11). Chunks consume the file in order,
 * so a moving cursor over the file text locates each chunk's
 * first line; the page at that position is the last marker at
 * or before it. Fail-soft throughout: a file without markers,
 * or a chunk whose first line cannot be located, is left
 * unannotated and keeps the previous behavior.
 */
function annotateAgentDataChunkStartPages(fileText: string, fileChunks: readonly AgentDataChunk[]): void {
  if (!fileText.includes('=== Page')) return;
  const lines = fileText.split('\n');
  // Page in effect at the start of each file line.
  const pageAtLine: number[] = new Array(lines.length);
  let current: number | null = null;
  lines.forEach((line, index) => {
    const marker = agentDataPageMarkerValue(line);
    if (marker !== null) current = marker;
    pageAtLine[index] = current ?? 0;
  });
  let cursor = 0;
  for (const chunk of fileChunks) {
    const firstLine = chunk.text.split('\n').map((line) => line.trim()).find((line) => line.length > 0);
    if (!firstLine) continue;
    const found = lines.findIndex((line, index) => index >= cursor && line.trim() === firstLine);
    if (found < 0) continue;
    const page = pageAtLine[found];
    if (page !== undefined && page > 0) chunk.startPage = page;
    cursor = found;
  }
}

/**
 * The page a chunk-local line falls on (F11): the chunk's
 * annotated start page, advanced by any marker lines inside
 * the chunk up to and including the line itself. Null when no
 * page can be determined (the file has no markers) — callers
 * then keep their previous location shape.
 */
export function agentDataChunkLinePage(chunk: AgentDataChunk, lineIndex: number): number | null {
  let page: number | null = chunk.startPage ?? null;
  const lines = chunk.text.split('\n');
  const last = Math.min(lineIndex, lines.length - 1);
  for (let index = 0; index <= last; index += 1) {
    const marker = agentDataPageMarkerValue(lines[index] ?? '');
    if (marker !== null) page = marker;
  }
  return page;
}

export type AgentDataAggregate = { sum: number; count: number; mean: number };

export interface AgentAttachmentDataView {
  files: AgentDataFileProfile[];
  chunks: AgentDataChunk[];
  totalChunks: number;
  /**
   * The coverage yardstick for `rows` output: the field name every
   * output row must carry (`keyField`) and the exact set of values it
   * must cover once each (`expectedKeys`). Sourced from the primary
   * table file's key column when one exists; otherwise each file is
   * one item and the key is the file name.
   */
  keyField: string;
  expectedKeys: string[];
  /**
   * The primary table's file name, present exactly when the primary
   * table carries the key column the coverage yardstick is anchored
   * on. The analyzer's `rows` contract is anchored on it (Basel
   * segment-2 fix, 案1): rows are extracted from this file's chunks
   * only; every other file is reference material.
   */
  primaryFileName?: string;
  /**
   * The primary table's numeric cells by key value (deterministic
   * numeric copy, Basel coverage diagnosis 2026-11-24 案1): for
   * each key of the primary table, the input's own cell text for
   * every declared numeric column, taken from the same parse that
   * produced the chunk texts. Present exactly when the primary
   * table carries the key column and declares at least one
   * numeric column. The analyzer replaces a model row's numeric
   * cells with these values before coverage runs, so a
   * transcription error in a copied column can neither fail nor
   * silently pass the gate. A key value that appears more than
   * once in the input is absent: the copy never guesses between
   * two source rows.
   */
  primaryNumericCellsByKey?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** Numeric columns of the primary table (the key-bearing one, else
   * the first table), with aggregates recomputed from the input. */
  numericColumns: string[];
  aggregates: Readonly<Record<string, AgentDataAggregate>>;
  /**
   * Required output columns (failure diagnosis 2026-11-24, 対策4):
   * the header of the set's output-schema file (a `*.schema.csv` /
   * `*.schema.tsv` table — the ALE Basel set ships
   * `classified_events.schema.csv` naming exactly the columns the
   * deliverable must carry), when the set carries one. The rows
   * contract names these columns as mandatory and the final
   * coverage gate fails closed when one is missing, so a run can
   * no longer "complete" with the task's derived columns absent —
   * the failure shape the diagnosis measured (the input copied
   * verbatim, no classification columns, scored Fail/0 while the
   * coverage gate passed). Absent when the set carries no schema
   * file: every other set's behavior is unchanged.
   */
  requiredOutputColumns?: string[];
}

type ParsedTable = {
  header: string[];
  /** Raw lines (header excluded), kept verbatim for chunking. */
  rowLines: string[];
  /** Trimmed cell values per data row, for key/numeric detection. */
  rows: string[][];
  delimiter: string;
};

function parseNumericCell(raw: string): number | null {
  const cleaned = raw.replace(/[\s,¥円%]/g, '');
  if (!cleaned || !/^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

/**
 * Table detection (design §3.2): the delimiter comes from the header
 * line; the file is a table when at least two non-empty lines remain
 * from the header on and (almost) every line splits into the header's
 * column count (≥2). Cell splitting is deliberately naive (no quote
 * awareness): a quoted CSV whose cells contain delimiters fails the
 * column-consistency check and is treated as prose rather than being
 * misparsed into a wrong table.
 *
 * Heading lines (Basel fix A, diagnosis
 * AGENT_BASEL_DATA_OUTPUT_INVALID_DIAGNOSIS_2026-11-23): spreadsheet
 * exports converted to TSV/CSV text commonly open with delimiter-free
 * heading lines — the ALE Basel set's files start with
 * `## sheet: Sheet1`, a line the dataset-side xlsx→TSV conversion
 * added (ORIGIN itself has no xlsx extraction that emits it). Judging
 * the delimiter from the literal first line made every such file
 * prose: the real table never anchored the coverage yardstick, which
 * a schema sample elsewhere in the set then hijacked. The header
 * candidate is therefore the first line that contains a delimiter at
 * all; delimiter-free lines before it are headings and are skipped —
 * they never enter the header, the rows or the chunks. When the first
 * line already carries a delimiter nothing is skipped and the
 * behavior is exactly the pre-fix one.
 */
function parseTable(text: string): ParsedTable | null {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  let headerIndex = 0;
  while (
    headerIndex < lines.length
    && !lines[headerIndex].includes('\t')
    && !lines[headerIndex].includes(',')
  ) {
    headerIndex += 1;
  }
  const tableLines = lines.slice(headerIndex);
  if (tableLines.length < 2) return null;
  const first = tableLines[0];
  const delimiter = first.includes('\t') ? '\t' : first.includes(',') ? ',' : null;
  if (!delimiter) return null;
  const split = (line: string) => line.split(delimiter).map((cell) => cell.trim());
  const header = split(first);
  if (header.length < 2) return null;
  const rows = tableLines.slice(1).map(split);
  const consistent = rows.filter((row) => row.length === header.length).length;
  if (consistent < Math.ceil(rows.length * 0.9)) return null;
  const keptRows = rows.filter((row) => row.length === header.length);
  const keptLines = tableLines.slice(1).filter((_, index) => rows[index].length === header.length);
  return { header, rowLines: keptLines, rows: keptRows, delimiter };
}

function detectKeyColumn(table: ParsedTable): { index: number; name: string } | null {
  for (let column = 0; column < table.header.length; column += 1) {
    const values = table.rows.map((row) => row[column]);
    if (values.length === 0) continue;
    if (values.some((value) => value.length === 0)) continue;
    if (new Set(values).size !== values.length) continue;
    return { index: column, name: table.header[column] || `column-${column + 1}` };
  }
  return null;
}

function detectNumericColumns(table: ParsedTable): string[] {
  const numeric: string[] = [];
  for (let column = 0; column < table.header.length; column += 1) {
    if (table.rows.length === 0) break;
    if (table.rows.every((row) => parseNumericCell(row[column]) !== null)) {
      numeric.push(table.header[column] || `column-${column + 1}`);
    }
  }
  return numeric;
}

/** Splits a text into its ASCII and non-ASCII char counts for
 * the token estimator below. Iterating UTF-16 code units counts
 * an astral character twice — the conservative direction, and
 * immaterial at these sizes. */
function splitCharKinds(text: string): { ascii: number; nonAscii: number } {
  let ascii = 0;
  let nonAscii = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) <= 0x7f) ascii += 1;
    else nonAscii += 1;
  }
  return { ascii, nonAscii };
}

/**
 * The deterministic per-row output estimate behind the primary
 * table's chunk budget (see
 * AGENT_ATTACHMENT_PRIMARY_TABLE_CHUNK_MAX_ESTIMATED_OUTPUT_TOKENS):
 * the analyzer answers one chunk with one JSON object per row,
 * whose fields are the output columns — the set's output-schema
 * columns when a schema file declares them, otherwise the
 * table's own header. The estimate rebuilds that object's size
 * from the parse: each field charges its name, the row's own
 * cell text when the input carries the column (values are
 * copied verbatim by contract), a fixed allowance for a derived
 * column the input does not carry, and 4 chars of JSON syntax
 * (two quotes, the colon, the comma); 2 more chars close the
 * object. Chars convert to tokens at the codebase's established
 * rates (estimateOriginGroqInputTokens): ASCII at chars / 2 —
 * the conservative estimator for English text — and non-ASCII
 * at 1 token per char, above the documented 1.3–2 chars per
 * token for Japanese, because copied Japanese values are the
 * case an underestimate would hurt. Calibration against the
 * measured Basel failure: the schema-shaped row estimates to
 * ~54 tokens against ~49 actual (2,043 tokens for 42 rows).
 * Goal-derived columns beyond the schema/header (a classify
 * goal's category column) are not foreseeable here and are
 * knowingly uncounted; the budget's 50% headroom under the
 * minimum completion budget absorbs them.
 */
function estimatePrimaryTableRowOutputTokens(
  table: ParsedTable,
  rowIndex: number,
  outputColumns: readonly string[],
): number {
  let asciiChars = 2;
  let nonAsciiChars = 0;
  const row = table.rows[rowIndex];
  for (const column of outputColumns) {
    const name = splitCharKinds(column);
    asciiChars += name.ascii + 4;
    nonAsciiChars += name.nonAscii;
    const inputIndex = table.header.indexOf(column);
    if (inputIndex >= 0) {
      const value = splitCharKinds(row[inputIndex] ?? '');
      asciiChars += value.ascii;
      nonAsciiChars += value.nonAscii;
    } else {
      asciiChars += AGENT_ATTACHMENT_DERIVED_OUTPUT_VALUE_CHARS;
    }
  }
  return Math.ceil(asciiChars / 2) + nonAsciiChars;
}

function chunkTable(
  name: string,
  table: ParsedTable,
  startIndex: number,
  rowOutputTokenEstimates?: readonly number[],
): { chunks: AgentDataChunk[]; rowIndexesPerChunk: number[][] } {
  const headerLine = table.rowLines.length > 0
    ? tableHeaderLine(table)
    : '';
  const chunks: AgentDataChunk[] = [];
  const rowIndexesPerChunk: number[][] = [];
  let current: string[] = [];
  let currentRowIndexes: number[] = [];
  let currentChars = 0;
  let currentEstimatedOutputTokens = 0;
  const flush = () => {
    if (current.length === 0) return;
    chunks.push({
      index: startIndex + chunks.length,
      fileName: name,
      text: [headerLine, ...current].join('\n'),
      ...(rowOutputTokenEstimates !== undefined ? { estimatedOutputTokens: currentEstimatedOutputTokens } : {}),
    });
    rowIndexesPerChunk.push(currentRowIndexes);
    current = [];
    currentRowIndexes = [];
    currentChars = 0;
    currentEstimatedOutputTokens = 0;
  };
  // rowLines[i] and rows[i] are the same kept row (both were filtered
  // by the same column-consistency predicate), so the index packed
  // here identifies the parsed row a chunk line came from.
  for (let rowIndex = 0; rowIndex < table.rowLines.length; rowIndex += 1) {
    const line = table.rowLines[rowIndex];
    const rowEstimatedOutputTokens = rowOutputTokenEstimates?.[rowIndex] ?? 0;
    let projected = currentChars + (current.length > 0 ? 1 : 0) + line.length;
    let projectedEstimatedOutputTokens = currentEstimatedOutputTokens + rowEstimatedOutputTokens;
    if (
      current.length > 0
      && rowOutputTokenEstimates !== undefined
      && projectedEstimatedOutputTokens > AGENT_ATTACHMENT_PRIMARY_TABLE_CHUNK_MAX_ESTIMATED_OUTPUT_TOKENS
    ) {
      flush();
      // The projections were computed against the flushed chunk;
      // the fresh chunk starts from this line alone.
      projected = line.length;
      projectedEstimatedOutputTokens = rowEstimatedOutputTokens;
    }
    if (current.length > 0 && headerLine.length + 1 + projected > AGENT_ATTACHMENT_CHUNK_MAX_CHARS) {
      flush();
      // The projections were computed against the flushed chunk;
      // the fresh chunk starts from this line alone.
      projected = line.length;
      projectedEstimatedOutputTokens = rowEstimatedOutputTokens;
    }
    current.push(line);
    currentRowIndexes.push(rowIndex);
    currentChars = projected;
    currentEstimatedOutputTokens = projectedEstimatedOutputTokens;
  }
  flush();
  return { chunks, rowIndexesPerChunk };
}

function tableHeaderLine(table: ParsedTable): string {
  return table.header.join(table.delimiter);
}

/**
 * The budget preflight (adjudication 2026-11-29, the Basel
 * budget fix generalized into a formula): before an analyzer
 * chunk is called, its price is reserved from three parts —
 * B_answer = ceil(rows × per-row tokens × 1.35), the answer the
 * chunk will produce; B_verify = items × 15, the verification
 * tail; B_plan = 400, the planning reserve. When the total
 * exceeds the completion budget the call is guaranteed, the
 * chunk is split into pieces of 10–15 items BEFORE any call, so
 * an oversized answer is never requested in the first place.
 * The formula lives in code only — no verification policy is
 * written into any prompt (the adjudication is explicit: the
 * prompt is not where budget is spent explaining itself).
 */
export const AGENT_ANALYZER_BUDGET_VERIFY_TOKENS_PER_ITEM = 15;
export const AGENT_ANALYZER_BUDGET_PLAN_TOKENS = 400;
export const AGENT_ANALYZER_PREFLIGHT_PIECE_MAX_ITEMS = 15;
export const AGENT_ANALYZER_PREFLIGHT_PIECE_MIN_ITEMS = 10;

export type AgentAnalyzerChunkBudget = {
  itemCount: number;
  bAnswer: number;
  bVerify: number;
  bPlan: number;
  total: number;
};

/**
 * The preflight price of one chunk, or null when the chunk is
 * not priceable: only primary-table chunks carry both the row
 * keys (the items) and the packing estimate (the per-row price).
 * Per-row tokens are the chunk's own measured estimate divided
 * by its rows — the same numbers the packing budget used.
 */
export function estimateAnalyzerChunkBudget(chunk: AgentDataChunk): AgentAnalyzerChunkBudget | null {
  const itemCount = chunk.rowKeys?.length ?? 0;
  if (itemCount === 0 || chunk.estimatedOutputTokens === undefined) return null;
  const perItemTokens = chunk.estimatedOutputTokens / itemCount;
  // The 1e-9 guard keeps binary floating dust (60 × 100 × 1.35
  // evaluating to 8100.000000000001) from adding a phantom token
  // to an exactly-integral price.
  const bAnswer = Math.ceil(itemCount * perItemTokens * 1.35 - 1e-9);
  const bVerify = itemCount * AGENT_ANALYZER_BUDGET_VERIFY_TOKENS_PER_ITEM;
  const bPlan = AGENT_ANALYZER_BUDGET_PLAN_TOKENS;
  return { itemCount, bAnswer, bVerify, bPlan, total: bAnswer + bVerify + bPlan };
}

/**
 * Splits a primary-table chunk into row-aligned pieces of at
 * most `rowsPerPiece` rows: the header line rides every piece,
 * the row lines and their keys stay in order and aligned (the
 * packing built them from the same parse). A chunk whose text
 * and keys do not align — never produced by the packing — is
 * returned unsplit rather than cut on a guess. Pieces are
 * call-sized views of the chunk: coverage keeps judging the
 * original chunk in the step's range, so a piece carries no
 * numericSums of its own.
 */
export function splitAnalyzerChunkByRows(chunk: AgentDataChunk, rowsPerPiece: number): AgentDataChunk[] {
  const rowKeys = chunk.rowKeys;
  if (!rowKeys || rowKeys.length === 0 || rowsPerPiece < 1 || rowKeys.length <= rowsPerPiece) return [chunk];
  const lines = chunk.text.split('\n');
  const header = lines[0] ?? '';
  const rowLines = lines.slice(1);
  if (rowLines.length !== rowKeys.length) return [chunk];
  const perRowEstimate = chunk.estimatedOutputTokens !== undefined
    ? chunk.estimatedOutputTokens / rowKeys.length
    : undefined;
  const pieces: AgentDataChunk[] = [];
  for (let offset = 0; offset < rowKeys.length; offset += rowsPerPiece) {
    const keys = rowKeys.slice(offset, offset + rowsPerPiece);
    pieces.push({
      ...chunk,
      text: [header, ...rowLines.slice(offset, offset + rowsPerPiece)].join('\n'),
      rowKeys: keys,
      numericSums: undefined,
      ...(perRowEstimate !== undefined ? { estimatedOutputTokens: Math.ceil(perRowEstimate * keys.length) } : {}),
    });
  }
  return pieces;
}

/**
 * Restricts a primary-table chunk to the rows whose keys are in
 * `keys` (DR-G17 completeness recovery): the header line plus the
 * selected rows' lines, in the chunk's own order, with the key
 * list narrowed to match. Built for re-asking a chunk call about
 * exactly the rows its first answer omitted — the restriction is
 * a faithful excerpt of the chunk the packing produced, never a
 * reconstruction. Returns null when the selection is empty or
 * covers the whole chunk (nothing to restrict), or when the
 * chunk's text and keys do not align — the same never-produced-
 * by-the-packing shape splitAnalyzerChunkByRows refuses to cut.
 * Like a split piece, the restriction carries no numericSums of
 * its own: coverage keeps judging the original chunk.
 */
export function restrictAnalyzerChunkToRowKeys(
  chunk: AgentDataChunk,
  keys: readonly string[],
): AgentDataChunk | null {
  const rowKeys = chunk.rowKeys;
  if (!rowKeys || rowKeys.length === 0 || keys.length === 0) return null;
  const wanted = new Set(keys);
  if (!rowKeys.some((key) => wanted.has(key))) return null;
  if (rowKeys.every((key) => wanted.has(key))) return null;
  const lines = chunk.text.split('\n');
  const header = lines[0] ?? '';
  const rowLines = lines.slice(1);
  if (rowLines.length !== rowKeys.length) return null;
  const selectedKeys: string[] = [];
  const selectedLines: string[] = [];
  rowKeys.forEach((key, position) => {
    if (!wanted.has(key)) return;
    selectedKeys.push(key);
    selectedLines.push(rowLines[position]);
  });
  if (selectedKeys.length === 0) return null;
  const perRowEstimate = chunk.estimatedOutputTokens !== undefined
    ? chunk.estimatedOutputTokens / rowKeys.length
    : undefined;
  return {
    ...chunk,
    text: [header, ...selectedLines].join('\n'),
    rowKeys: selectedKeys,
    numericSums: undefined,
    ...(perRowEstimate !== undefined ? { estimatedOutputTokens: Math.ceil(perRowEstimate * selectedKeys.length) } : {}),
  };
}

/**
 * The preflight's plan for one chunk: the chunk itself when it
 * is not priceable or already fits the available completion
 * budget; otherwise pieces sized to the largest band in
 * 10–15 items whose own preflight price fits. When even a
 * 10-item piece cannot fit (single rows priced above the
 * budget), the piece size falls below the band rather than
 * refusing the work — the budget_truncated split at execution
 * time is the backstop for what the preflight cannot solve.
 */
export function planAnalyzerChunkPieces(chunk: AgentDataChunk, availableCompletionTokens: number): AgentDataChunk[] {
  const budget = estimateAnalyzerChunkBudget(chunk);
  if (!budget || budget.total <= availableCompletionTokens) return [chunk];
  const perItemTokens = (chunk.estimatedOutputTokens ?? 0) / budget.itemCount;
  const requiredFor = (items: number): number => Math.ceil(items * perItemTokens * 1.35 - 1e-9)
    + items * AGENT_ANALYZER_BUDGET_VERIFY_TOKENS_PER_ITEM
    + AGENT_ANALYZER_BUDGET_PLAN_TOKENS;
  let rowsPerPiece = AGENT_ANALYZER_PREFLIGHT_PIECE_MAX_ITEMS;
  while (rowsPerPiece > 1 && requiredFor(rowsPerPiece) > availableCompletionTokens) rowsPerPiece -= 1;
  return splitAnalyzerChunkByRows(chunk, rowsPerPiece);
}

function chunkProse(name: string, text: string, startIndex: number): AgentDataChunk[] {
  const paragraphs = text.split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter((paragraph) => paragraph.length > 0);
  const units = paragraphs.length > 0 ? paragraphs : [text.trim()].filter((value) => value.length > 0);
  const chunks: AgentDataChunk[] = [];
  let current: string[] = [];
  let currentChars = 0;
  const flush = () => {
    if (current.length === 0) return;
    chunks.push({ index: startIndex + chunks.length, fileName: name, text: current.join('\n\n') });
    current = [];
    currentChars = 0;
  };
  for (const unit of units) {
    let projected = currentChars + (current.length > 0 ? 2 : 0) + unit.length;
    if (current.length > 0 && projected > AGENT_ATTACHMENT_CHUNK_MAX_CHARS) {
      flush();
      projected = unit.length;
    }
    current.push(unit);
    currentChars = projected;
  }
  flush();
  return chunks;
}

/**
 * Builds the full deterministic view of a set's texts: per-file
 * profiles, the global chunk list, the coverage yardstick and the
 * locally recomputed aggregates. The primary table is the first table
 * file with a key column (else the first table file); its key column
 * and numeric columns anchor coverage and aggregates.
 */
export function buildAgentAttachmentDataView(files: readonly AgentAttachmentDataInput[]): AgentAttachmentDataView {
  const profiles: AgentDataFileProfile[] = [];
  const chunks: AgentDataChunk[] = [];
  const tables = new Map<string, { table: ParsedTable; key: { index: number; name: string } | null; numeric: string[] }>();
  const tableChunkRowIndexes = new Map<string, Map<number, number[]>>();
  /** Whether the primary table — the first key-bearing table in
   * file order, the same selection the yardstick below applies —
   * has been seen yet. Its chunks alone carry the estimated-
   * output budget (案A). */
  let primaryBudgetClaimed = false;

  // Required output columns from the set's output-schema file
  // (対策4): the first file, in set order, named as a schema
  // (`*.schema.csv` / `*.schema.tsv`) that parses as a table with
  // a fully named header. The schema's own sample rows play no
  // part — only its header is the contract. Computed ahead of
  // the chunking loop because the primary table's estimated-
  // output packing prices its rows against these columns; the
  // parse is the same one the loop below performs, so the value
  // is identical to the post-loop computation it replaces.
  let requiredOutputColumns: string[] | undefined;
  for (const file of files) {
    if (!OUTPUT_SCHEMA_FILE_PATTERN.test(file.name)) continue;
    const schemaTable = parseTable(file.text);
    if (!schemaTable) continue;
    if (schemaTable.header.length === 0) continue;
    if (schemaTable.header.some((cell) => cell.length === 0)) continue;
    requiredOutputColumns = [...schemaTable.header];
    break;
  }

  for (const file of files) {
    const chunkCountBeforeFile = chunks.length;
    const table = parseTable(file.text);
    if (table) {
      const key = detectKeyColumn(table);
      const numeric = detectNumericColumns(table);
      tables.set(file.name, { table, key, numeric });
      profiles.push({
        name: file.name,
        kind: 'table',
        charCount: file.text.length,
        header: table.header,
        rowCount: table.rows.length,
        ...(key ? { keyColumn: key.name } : {}),
        ...(numeric.length > 0 ? { numericColumns: numeric } : {}),
      });
      const isPrimaryTable = key !== null && !primaryBudgetClaimed;
      if (isPrimaryTable) primaryBudgetClaimed = true;
      const packed = chunkTable(
        file.name,
        table,
        chunks.length,
        isPrimaryTable
          ? table.rows.map((_, rowIndex) => estimatePrimaryTableRowOutputTokens(
            table,
            rowIndex,
            requiredOutputColumns ?? table.header,
          ))
          : undefined,
      );
      chunks.push(...packed.chunks);
      const perChunk = new Map<number, number[]>();
      packed.chunks.forEach((chunk, position) => perChunk.set(chunk.index, packed.rowIndexesPerChunk[position]));
      tableChunkRowIndexes.set(file.name, perChunk);
    } else {
      profiles.push({ name: file.name, kind: 'prose', charCount: file.text.length });
      chunks.push(...chunkProse(file.name, file.text, chunks.length));
    }
    // F11: page context for this file's chunks, from the file's
    // own `=== Page N ===` markers (no-op without markers).
    annotateAgentDataChunkStartPages(file.text, chunks.slice(chunkCountBeforeFile));
  }

  const primaryName = profiles.find((profile) => profile.kind === 'table' && tables.get(profile.name)?.key)?.name
    ?? profiles.find((profile) => profile.kind === 'table')?.name;
  const primary = primaryName ? tables.get(primaryName) : undefined;

  let keyField = 'file';
  let expectedKeys = files.map((file) => file.name);
  if (primary?.key) {
    keyField = primary.key.name;
    expectedKeys = primary.table.rows.map((row) => row[primary.key!.index]);
  }

  const aggregates: Record<string, AgentDataAggregate> = {};
  const numericColumns = primary?.numeric ?? [];
  if (primary) {
    for (const columnName of numericColumns) {
      const columnIndex = primary.table.header.indexOf(columnName);
      if (columnIndex < 0) continue;
      let sum = 0;
      let count = 0;
      for (const row of primary.table.rows) {
        const value = parseNumericCell(row[columnIndex]);
        if (value !== null) { sum += value; count += 1; }
      }
      if (count > 0) aggregates[columnName] = { sum, count, mean: sum / count };
    }
  }

  // Chunk-local yardsticks for the primary table (Basel segment-2
  // fix, 案2): each primary chunk is annotated with the key values
  // of the rows packed into it and the per-column sums over those
  // rows, taken from the same parse that produced the chunk text.
  let primaryFileName: string | undefined;
  if (primary?.key && primaryName) {
    primaryFileName = primaryName;
    const primaryTable = primary.table;
    const keyColumnIndex = primary.key.index;
    const perChunk = tableChunkRowIndexes.get(primaryName);
    for (const chunk of chunks) {
      if (chunk.fileName !== primaryName) continue;
      const rowIndexes = perChunk?.get(chunk.index) ?? [];
      chunk.rowKeys = rowIndexes.map((rowIndex) => primaryTable.rows[rowIndex][keyColumnIndex]);
      const sums: Record<string, number> = {};
      for (const columnName of numericColumns) {
        const columnIndex = primaryTable.header.indexOf(columnName);
        if (columnIndex < 0) continue;
        let sum = 0;
        for (const rowIndex of rowIndexes) {
          const value = parseNumericCell(primaryTable.rows[rowIndex][columnIndex]);
          if (value !== null) sum += value;
        }
        sums[columnName] = sum;
      }
      chunk.numericSums = sums;
    }
  }

  // The primary table's numeric cells by key (deterministic
  // numeric copy, diagnosis 案1): the same parse's cell text,
  // indexed for the analyzer's pre-coverage replacement. Built
  // only for a keyed primary table — the same anchor the rows
  // contract and both coverage gates already use.
  let primaryNumericCellsByKey: Record<string, Record<string, string>> | undefined;
  if (primary?.key) {
    const keyIndex = primary.key.index;
    const numericIndexes: { name: string; index: number }[] = [];
    for (const columnName of numericColumns) {
      const columnIndex = primary.table.header.indexOf(columnName);
      if (columnIndex >= 0) numericIndexes.push({ name: columnName, index: columnIndex });
    }
    if (numericIndexes.length > 0) {
      const byKey = new Map<string, Record<string, string>>();
      const ambiguous = new Set<string>();
      for (const row of primary.table.rows) {
        const keyValue = row[keyIndex];
        if (keyValue === undefined || keyValue.length === 0) continue;
        if (ambiguous.has(keyValue)) continue;
        if (byKey.has(keyValue)) {
          // A repeated key cannot anchor a copy: drop the entry
          // rather than pick one of two source rows.
          byKey.delete(keyValue);
          ambiguous.add(keyValue);
          continue;
        }
        const cells: Record<string, string> = {};
        for (const { name, index } of numericIndexes) cells[name] = row[index];
        byKey.set(keyValue, cells);
      }
      if (byKey.size > 0) primaryNumericCellsByKey = Object.fromEntries(byKey);
    }
  }

  return {
    files: profiles,
    chunks,
    totalChunks: chunks.length,
    keyField,
    expectedKeys,
    ...(primaryFileName ? { primaryFileName } : {}),
    ...(primaryNumericCellsByKey ? { primaryNumericCellsByKey } : {}),
    numericColumns,
    aggregates,
    ...(requiredOutputColumns ? { requiredOutputColumns } : {}),
  };
}

/** The file-name shape of an output schema (対策4): a table file
 * whose name marks it as the deliverable's schema, not data. */
const OUTPUT_SCHEMA_FILE_PATTERN = /\.schema\.(?:csv|tsv)$/i;

export type AgentDataRow = Record<string, string>;

/** Per-numeric-column sums of a failed coverage verification
 * (coverage observability follow-on, diagnosis 2026-11-23): the
 * yardstick's own sum, the sum over the output rows' readable
 * values, their difference, and how many output cells carried a
 * value the numeric parser could not read. Until now the sums were
 * computed for the comparison and discarded at that instant, so a
 * numeric mismatch recorded only the column's name and a
 * transcription error (a dropped digit) was indistinguishable from
 * a notation error (a value written in a form the parser rejects).
 * The two signatures separate here: a digit drop shows a nonzero
 * difference with an unparseable count of zero; a notation failure
 * shows the count. Deterministic aggregates only — no cell text
 * ever enters this shape. */
export type AgentDataNumericColumnDetail = {
  column: string;
  /** The yardstick's own sum for the column (the input side). */
  expectedSum: number;
  /** The sum over the output rows' values the numeric parser
   * could read. */
  outputSum: number;
  /** outputSum - expectedSum: what the transcription lost (or
   * gained), in the column's own units. */
  difference: number;
  /** Output cells that carried a non-blank value the numeric
   * parser could not read and the sum therefore excluded. */
  unparseableCount: number;
};

export type AgentDataCoverageResult =
  | { ok: true; coveredKeys: number }
  | {
      ok: false;
      expected: number;
      covered: number;
      missing: string[];
      duplicated: string[];
      unexpected: string[];
      numericMismatch: string[];
      numericDetails: AgentDataNumericColumnDetail[];
    };

/**
 * The coverage verification (design §3.5.1): for `rows` output, every
 * expected key must appear exactly once, no foreign key may appear,
 * and for each numeric column the output rows carry under the input's
 * column name, the values must sum to the input's own sum (a per-row
 * two-decimal rounding tolerance absorbs model-side rounding; the
 * values themselves are supposed to be copied verbatim, which the
 * analyzer instruction demands).
 */
export function verifyAgentDataCoverage(
  view: AgentAttachmentDataView,
  rows: readonly AgentDataRow[],
): AgentDataCoverageResult {
  return verifyCoverageAgainstYardstick(view, rows);
}

/**
 * The required-columns check (failure diagnosis 2026-11-24, 対策4):
 * the schema columns the merged rows fail to carry. A column is
 * missing when at least one row lacks a non-blank value for it —
 * the deliverable's contract is per row (one classified row per
 * input event), so a column present on some rows and blank on
 * others is a column the run did not produce. Returns the missing
 * column names in schema order; empty when the set carries no
 * schema or every row carries every column.
 */
export function findMissingAgentDataRequiredColumns(
  view: AgentAttachmentDataView,
  rows: readonly AgentDataRow[],
): string[] {
  const required = view.requiredOutputColumns;
  if (!required || required.length === 0) return [];
  if (rows.length === 0) return [...required];
  return required.filter((column) =>
    rows.some((row) => typeof row[column] !== 'string' || row[column].trim().length === 0));
}

type AgentDataCoverageYardstick = {
  keyField: string;
  expectedKeys: readonly string[];
  numericColumns: readonly string[];
  aggregates: Readonly<Record<string, AgentDataAggregate>>;
};

function verifyCoverageAgainstYardstick(
  yardstick: AgentDataCoverageYardstick,
  rows: readonly AgentDataRow[],
): AgentDataCoverageResult {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = row[yardstick.keyField];
    if (typeof key === 'string' && key.length > 0) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const expected = new Set(yardstick.expectedKeys);
  const missing = yardstick.expectedKeys.filter((key) => !counts.has(key));
  const duplicated = [...counts.entries()].filter(([, count]) => count > 1).map(([key]) => key);
  const unexpected = [...counts.keys()].filter((key) => !expected.has(key));

  const numericMismatch: string[] = [];
  const numericDetails: AgentDataNumericColumnDetail[] = [];
  for (const columnName of yardstick.numericColumns) {
    const aggregate = yardstick.aggregates[columnName];
    if (!aggregate) continue;
    let outputSum = 0;
    let seen = 0;
    let unparseable = 0;
    for (const row of rows) {
      const raw = row[columnName];
      if (typeof raw !== 'string') continue;
      const value = parseNumericCell(raw);
      if (value !== null) { outputSum += value; seen += 1; }
      else if (raw.trim().length > 0) unparseable += 1;
    }
    // The judgment is unchanged: a column with no readable value at
    // all is not compared, exactly as before — the detail record
    // below is observability only and never feeds the verdict.
    if (seen > 0) {
      const tolerance = 0.01 * Math.max(1, aggregate.count);
      if (Math.abs(outputSum - aggregate.sum) > tolerance) numericMismatch.push(columnName);
    }
    if (seen > 0 || unparseable > 0) {
      numericDetails.push({
        column: columnName,
        expectedSum: aggregate.sum,
        outputSum,
        difference: outputSum - aggregate.sum,
        unparseableCount: unparseable,
      });
    }
  }

  if (missing.length === 0 && duplicated.length === 0 && unexpected.length === 0 && numericMismatch.length === 0) {
    return { ok: true, coveredKeys: expected.size };
  }
  return {
    ok: false,
    expected: expected.size,
    covered: yardstick.expectedKeys.filter((key) => counts.get(key) === 1).length,
    missing,
    duplicated,
    unexpected,
    numericMismatch,
    numericDetails,
  };
}

/**
 * The chunk-local coverage verification (Basel segment-2 fix, 案2):
 * the same all-or-nothing judgment as verifyAgentDataCoverage, taken
 * against the yardstick of one step's primary-table chunks — the
 * keys packed into those chunks, each exactly once, and the
 * per-column sums over their rows. Until now only the final step
 * verified anything, over the whole merged chain: the segment
 * holding every target row passed unverified and a shortfall
 * surfaced one segment later, in a step whose range held no target
 * at all, with no way to attribute it. A step that completes
 * primary-table chunks now answers for exactly those chunks; the
 * final whole-set verification above remains the last gate and its
 * meaning is unchanged.
 */
export function verifyAgentDataLocalCoverage(
  view: AgentAttachmentDataView,
  chunks: readonly AgentDataChunk[],
  rows: readonly AgentDataRow[],
): AgentDataCoverageResult {
  const expectedKeys: string[] = [];
  let rowCount = 0;
  for (const chunk of chunks) {
    expectedKeys.push(...(chunk.rowKeys ?? []));
    rowCount += chunk.rowKeys?.length ?? 0;
  }
  const aggregates: Record<string, AgentDataAggregate> = {};
  for (const columnName of view.numericColumns) {
    let sum = 0;
    let present = false;
    for (const chunk of chunks) {
      const chunkSum = chunk.numericSums?.[columnName];
      if (typeof chunkSum === 'number') { sum += chunkSum; present = true; }
    }
    if (present) aggregates[columnName] = { sum, count: rowCount, mean: rowCount > 0 ? sum / rowCount : 0 };
  }
  return verifyCoverageAgainstYardstick(
    { keyField: view.keyField, expectedKeys, numericColumns: view.numericColumns, aggregates },
    rows,
  );
}

/**
 * The deterministic numeric copy (Basel coverage diagnosis
 * 2026-11-24, 案1): replaces, in place, the declared numeric
 * columns of every output row whose key matches a primary-table
 * row with the input's own cell text for that key. The model is
 * thereby never the source of a copied number: a transcription
 * error in a numeric column (production measurement: an output
 * sum of 65,030,000 against the input's 212,750,000, compounded
 * across cells with nothing unparseable) is corrected before
 * either coverage gate runs, and the gates keep judging what
 * they are meant to judge — key coverage and the generated
 * columns — over values that are the input's by construction.
 * This is the mechanical form of the instruction the coverage
 * contract already states ("the values themselves are supposed
 * to be copied verbatim"), not a change of meaning. Only the
 * primary table's declared numeric columns are touched; every
 * other cell, including model-generated columns, stays exactly
 * as the model wrote it. A row whose key matches no input row
 * is left untouched — the copy never invents a source — as is a
 * row without a key; coverage still fails such rows on its own
 * terms. Returns the number of cells replaced.
 */
export function applyAgentDataNumericCopy(
  view: AgentAttachmentDataView,
  rows: readonly AgentDataRow[],
): number {
  const byKey = view.primaryNumericCellsByKey;
  if (!byKey || view.numericColumns.length === 0) return 0;
  let replaced = 0;
  for (const row of rows) {
    const key = row[view.keyField];
    if (typeof key !== 'string' || key.length === 0) continue;
    if (!Object.prototype.hasOwnProperty.call(byKey, key)) continue;
    const cells = byKey[key];
    for (const columnName of view.numericColumns) {
      const inputValue = cells[columnName];
      if (inputValue === undefined) continue;
      if (row[columnName] !== inputValue) {
        row[columnName] = inputValue;
        replaced += 1;
      }
    }
  }
  return replaced;
}

/**
 * Whether the rows yardstick is a real table key. When no table file
 * carries a key column, `expectedKeys` degenerates to the set's file
 * names and `keyField` to the literal 'file' — a yardstick that asks
 * the model to emit each file name exactly once. That says nothing
 * about the content, and it cannot be satisfied reliably when a file
 * spans several chunks: the per-chunk model calls are independent,
 * so no call can know whether another chunk of the same file already
 * emitted its name (ALE day-1, 2026-11-21: the K8s set's
 * cluster_state.txt spans two chunks and failed coverage
 * deterministically). Coverage for such sets is verified on
 * deterministic facts instead (verifyAgentDataChunkCoverage); the
 * key-multiset verification above stays in force for sets with a
 * real table key.
 */
export function agentDataUsesFileNameKeys(view: AgentAttachmentDataView): boolean {
  return !view.files.some(
    (file) => file.kind === 'table' && file.keyColumn !== undefined && file.keyColumn === view.keyField,
  );
}

export type AgentDataChunkCoverageResult =
  | { ok: true; processedChunks: number }
  | { ok: false; expectedChunks: number; processedChunks: number; rowCount: number };

/**
 * Coverage for `rows` output over a file-name-key set (design §3.5.1,
 * prose branch): the deterministic facts are the processed chunk
 * range and a non-empty result. Every chunk of the set must have
 * been presented to the model across the analyzer chain — each step
 * either processes its whole range or fails the step, and the final
 * step checks the predecessor bundle's recorded processed count
 * plus its own range against the set's total, so a skipped or
 * double-counted range fails the equality — and the merged rows
 * must not be empty: rows over a non-empty set that extract nothing
 * are an empty result, not coverage. Content correctness was never
 * what the file-name key check verified either; where a real table
 * key exists, the stricter key/numeric verification applies instead.
 */
export function verifyAgentDataChunkCoverage(
  view: AgentAttachmentDataView,
  processedChunks: number,
  rowCount: number,
): AgentDataChunkCoverageResult {
  if (processedChunks === view.totalChunks && rowCount > 0) {
    return { ok: true, processedChunks };
  }
  return { ok: false, expectedChunks: view.totalChunks, processedChunks, rowCount };
}

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Renders merged `rows` output as CSV text for the document step:
 * the key field first, then the remaining fields in first-seen
 * order. */
export function renderAgentDataRowsCsv(view: AgentAttachmentDataView, rows: readonly AgentDataRow[]): string {
  const columns: string[] = [view.keyField];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!columns.includes(key)) columns.push(key);
    }
  }
  const lines = [columns.map(csvCell).join(',')];
  for (const row of rows) {
    lines.push(columns.map((column) => csvCell(row[column] ?? '')).join(','));
  }
  return lines.join('\n');
}
