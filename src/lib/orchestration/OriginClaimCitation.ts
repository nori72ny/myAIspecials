import type { OriginAnswerEvidenceItem } from "./OriginAnswerEnvelope.js";
import { normalizeOriginPublicHttpsUrl } from "./OriginPublicSourceUrl.js";
import { containsSensitiveInput } from "./SensitiveInputDetector.js";

const MAX_CITATIONS = 10;
const MAX_CLAIM_LENGTH = 1_000;
const MAX_LABEL_LENGTH = 200;
const CITATION_MARKERS = [
  "〔出典: [",
  "〔出典： [",
  "〔Source: [",
] as const;
const CITATION_OPENINGS = ["〔出典:", "〔出典：", "〔Source:"] as const;
const COMPLETE_CITATION_TAIL = /\]\([^)]*\)〕/;
const EMPTY_CITATION_BRACKET = /〔(?:出典|Source)[:：]\s*〕/g;
// DR-P36 (register §48): the 【出典: …】 bracket family. No stage
// of this system ever emits it — the system's citation forms are
// 〔出典: [label](url)〕 and [S#](url) — so on the direct path,
// the only caller of the cleanup below, a 【出典 bracket is a
// model-invented attribution by construction (production
// e1b62af6 SP-F4: "【出典: 国際測量協会（IUGG）】" attached to a
// value answered from memory, with empty evidence). It has no
// complete-tail form and is always removed.
const ALT_CITATION_OPENINGS = ["【出典:", "【出典："] as const;

interface CitationOpeningMatch {
  index: number;
  closingBracket: string;
  /** Whether a complete citation tail can validate this opening. */
  tailForm: boolean;
}

function earliestCitationOpening(text: string, fromIndex: number): CitationOpeningMatch | null {
  let best: CitationOpeningMatch | null = null;
  for (const opening of CITATION_OPENINGS) {
    const candidate = text.indexOf(opening, fromIndex);
    if (candidate >= 0 && (best === null || candidate < best.index)) {
      best = { index: candidate, closingBracket: "〕", tailForm: true };
    }
  }
  for (const opening of ALT_CITATION_OPENINGS) {
    const candidate = text.indexOf(opening, fromIndex);
    if (candidate >= 0 && (best === null || candidate < best.index)) {
      best = { index: candidate, closingBracket: "】", tailForm: false };
    }
  }
  return best;
}

/**
 * Dangling citation fragments (DR-P31, register §41): a citation
 * opening that never completes — the generation stopped mid-citation,
 * or the unverified-URL strip removed the citation's only content —
 * leaves the answer presenting an empty source slot as if a source
 * followed (production F5: 「…起きました。〔出典: 」 with empty
 * evidence, delivered as a normal answer). No stage validated the
 * markers' completeness: the fabricated-citation check matches only
 * CLOSED brackets, and the extractor above silently skips malformed
 * lines. The deterministic repair removes the fragment itself —
 * the claim text before it stands on its own, and no source is
 * invented (the DR-P09 discipline: a fabricated URL would be
 * worse). Complete citations are never touched, and lines inside
 * complete fenced code blocks are left alone (an unclosed fence
 * is prose, the response policy's rule).
 *
 * DR-P36 extends the same discipline to the unverifiable closed
 * forms on the direct path: a 〔出典 bracket whose remainder holds
 * no complete citation tail (a label alone, left behind when the
 * URL gate stripped its invented URL), and every 【出典 bracket
 * (see ALT_CITATION_OPENINGS). The removal spans the bracket
 * itself when its closing bracket is on the same line, and runs
 * to the end of the line when it is not — the DR-P31 fragment
 * shape. The claim text around the bracket is preserved.
 */
export function removeDanglingOriginCitationFragments(
  content: string,
): { text: string; removedCount: number } {
  let removedCount = 0;
  const lines = content.split("\n");
  // Mark the lines inside complete fence pairs first.
  const fenced = new Array<boolean>(lines.length).fill(false);
  let fenceStart = -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (!/^\s*```/.test(lines[index] ?? "")) continue;
    if (fenceStart < 0) {
      fenceStart = index;
    } else {
      for (let inner = fenceStart; inner <= index; inner += 1) fenced[inner] = true;
      fenceStart = -1;
    }
  }
  const cleaned = lines.map((line, index) => {
    if (fenced[index]) return line;
    let text = line.replace(EMPTY_CITATION_BRACKET, () => {
      removedCount += 1;
      return "";
    });
    let cursor = 0;
    for (;;) {
      const opening = earliestCitationOpening(text, cursor);
      if (opening === null) break;
      if (opening.tailForm) {
        const tail = COMPLETE_CITATION_TAIL.exec(text.slice(opening.index));
        if (tail) {
          // A complete citation: skip past its closing bracket
          // and keep scanning for further openings after it.
          cursor = opening.index + (tail.index ?? 0) + tail[0].length;
          continue;
        }
      }
      const closingIndex = text.indexOf(opening.closingBracket, opening.index);
      if (closingIndex >= 0) {
        text = text.slice(0, opening.index) + text.slice(closingIndex + 1);
        cursor = opening.index;
      } else {
        text = text.slice(0, opening.index).replace(/[ \t]+$/, "");
        cursor = text.length;
      }
      removedCount += 1;
    }
    return text;
  });
  return { text: cleaned.join("\n"), removedCount };
}

function cleanClaim(value: string): string {
  return value
    .trim()
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+[.)]\s+/, "")
    .trim();
}

export function extractExplicitOriginClaimCitations(
  content: string,
): OriginAnswerEvidenceItem[] {
  const citations: OriginAnswerEvidenceItem[] = [];
  const seen = new Set<string>();

  for (const line of content.split(/\r?\n/)) {
    if (citations.length >= MAX_CITATIONS) break;

    let markerIndex = -1;
    let marker = "";
    for (const candidate of CITATION_MARKERS) {
      const candidateIndex = line.indexOf(candidate);
      if (candidateIndex >= 0 && (markerIndex < 0 || candidateIndex < markerIndex)) {
        markerIndex = candidateIndex;
        marker = candidate;
      }
    }
    if (markerIndex < 0) continue;

    const claim = cleanClaim(line.slice(0, markerIndex));
    const labelStart = markerIndex + marker.length - 1;
    const separator = line.indexOf("](", labelStart + 1);
    const urlEnd = separator >= 0 ? line.indexOf(")", separator + 2) : -1;
    const blockEnd = urlEnd >= 0 ? line.indexOf("〕", urlEnd + 1) : -1;
    if (
      !claim
      || claim.length > MAX_CLAIM_LENGTH
      || containsSensitiveInput(claim)
      || separator < 0
      || urlEnd < 0
      || blockEnd !== urlEnd + 1
      || line.slice(blockEnd + 1).trim().length > 0
    ) continue;

    const label = line.slice(labelStart + 1, separator).trim();
    const sourceUrl = normalizeOriginPublicHttpsUrl(
      line.slice(separator + 2, urlEnd).trim(),
    );
    if (!label || label.length > MAX_LABEL_LENGTH || !sourceUrl) continue;

    const key = `${claim}\u0000${sourceUrl}`;
    if (seen.has(key)) continue;
    seen.add(key);
    citations.push({
      label,
      sourceUrl,
      claim,
      claimBinding: "explicit-inline-citation",
      evidenceLevel: "provided",
      checks: {
        safeUrl: "passed",
        content: "not-run",
        freshness: "not-run",
        claimSupport: "not-run",
      },
    });
  }

  return citations;
}
