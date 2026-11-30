const PBKDF2_ITERATIONS = 600_000;
const DERIVED_KEY_BITS = 256;
const MIN_ENTROPY_LENGTH = 16;
const MIN_SHANNON_ENTROPY = 4.5;
const REDACTION = "[REDACTED_SECRET]";

/**
 * Derives a non-extractable AES-GCM-256 key for local/server-side protected
 * material. The salt must be application-specific and non-secret.
 */
export async function deriveSanitizerKey(secret: string, salt: Uint8Array): Promise<CryptoKey> {
  if (!secret || salt.byteLength < 16) throw new Error("Sanitizer key material and a 128-bit salt are required.");
  const baseKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: DERIVED_KEY_BITS },
    false,
    ["encrypt", "decrypt"],
  );
}

function shannonEntropy(value: string): number {
  if (!value) return 0;
  const counts = new Map<string, number>();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth(?:entication)?|password|passwd|secret|private[_-]?key)\s*[:=]\s*["']?[^\s"'`,;]+/gi,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/gi,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
];

const CJK_CHARACTER_PATTERN = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/g;

function segmentLooksLikePublicText(segment: string): boolean {
  if (segment.length < MIN_ENTROPY_LENGTH) return true;
  // A long hex run is a credential shape (e.g. a SigV4 signature):
  // its per-character entropy caps at 4.0, under the threshold, but
  // its total entropy is hundreds of bits.
  if (/^[0-9a-f]{32,}$/i.test(segment)) return false;
  if ((segment.match(CJK_CHARACTER_PATTERN) ?? []).length >= 2) return true;
  if (shannonEntropy(segment) > MIN_SHANNON_ENTROPY) return false;
  // A percent-encoded secret hides behind low per-character entropy in
  // its raw form; judge the decoded form too when it differs.
  try {
    const decoded = decodeURIComponent(segment);
    if (decoded !== segment) {
      if ((decoded.match(CJK_CHARACTER_PATTERN) ?? []).length >= 2) return true;
      if (decoded.length >= MIN_ENTROPY_LENGTH && shannonEntropy(decoded) > MIN_SHANNON_ENTROPY) return false;
    }
  } catch {
    // Malformed percent-encoding: the raw-form verdict stands.
  }
  return true;
}

/**
 * A well-formed public http(s) URL is not a secret candidate for the
 * entropy pass (DR-P08 round 2, 2026-11-30). The grounded-research
 * evidence packet presents each source's URL as a JSON string —
 * `url_json: "https://…"` — and the surrounding quotes tip the token's
 * entropy over the masking threshold (measured: the bare Wikipedia
 * URL for 夏目漱石 scores 4.495, the quoted form 4.555, threshold
 * 4.5), so the synthesis model received `url_json:
 * [REDACTED_SECRET]`, could not write the citation token the output
 * contract demands, and every synthesis was discarded for zero
 * coverage. Credential-shaped material is still caught before this
 * pass by SECRET_PATTERNS, and the exemption is refused whenever any
 * part of the URL could carry a credential: userinfo, or a
 * high-entropy segment in the path, query, or fragment (a signed
 * URL's signature, a reset link's token) — those tokens keep today's
 * masking exactly.
 */
function isPublicUrlValue(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  const segments = [
    ...url.pathname.split("/"),
    ...url.search.replace(/^\?/, "").split(/[&=]/),
    ...url.hash.replace(/^#/, "").split(/[&=]/),
  ];
  return segments.every(segmentLooksLikePublicText);
}

/**
 * The grounded-research evidence packet presents each source's
 * citation token as a standalone token — `citation_token:
 * [S1](https://…)` — and the output contract instructs the model to
 * copy that token character-for-character. The entropy pass saw only
 * the token's core (`S1](https://…`, bracket and closing paren
 * stripped as punctuation), which does not start with the scheme, so
 * the round-2 exemption missed it and the model received
 * `citation_token: [[REDACTED_SECRET])` — the one field it must copy
 * verbatim, destroyed (DR-P08 round 3, production 379a7155: every
 * synthesis discarded with citedUnits 0 while the scrub removed the
 * copied debris from the drafts). The same token shape rides
 * conversation history (prior answers' citations) and the
 * quote-first registry, so the exemption belongs here, in the pass
 * itself. The shape is anchored and S-numbered — the app's own
 * citation syntax only — and the wrapped URL must still pass the
 * full public-URL judgement above, so a credential-shaped segment
 * inside the token keeps today's masking exactly.
 */
const CITATION_TOKEN_CORE_PATTERN = /^\[?S\d+\]\((https?:\/\/[^\s)]+)\)?$/;

function isPublicUrlCandidate(candidate: string): boolean {
  const unquoted = candidate.replace(/^["']+|["']+$/g, "");
  if (unquoted.includes("REDACTED")) return false;
  if (/^https?:\/\//i.test(unquoted)) return isPublicUrlValue(unquoted);
  const citationCore = CITATION_TOKEN_CORE_PATTERN.exec(unquoted);
  if (citationCore) return isPublicUrlValue(citationCore[1]);
  return false;
}

function maskHighEntropyTokens(value: string): string {
  return value.replace(/\S+/g, (token) => {
    const candidate = token.replace(/^[({[<]+|[\])}>.,;:]+$/g, "");
    if (candidate.length < MIN_ENTROPY_LENGTH || shannonEntropy(candidate) <= MIN_SHANNON_ENTROPY) return token;
    // Natural-language CJK tokens are high-entropy under character-frequency
    // heuristics but are not useful secret candidates. Explicit secret patterns
    // above still redact credential-shaped CJK-adjacent values before this pass.
    if ((candidate.match(CJK_CHARACTER_PATTERN) ?? []).length >= 2) return token;
    if (isPublicUrlCandidate(candidate)) return token;
    return token.replace(candidate, REDACTION);
  });
}

/**
 * Fail-closed pre-egress sanitizer. It is intentionally deterministic and
 * synchronous so every provider payload can pass through it immediately
 * before JSON serialization/fetch. It never logs or returns the original
 * secret when a rule matches.
 */
export function sanitizePreEgress(value: string): string {
  if (typeof value !== "string") throw new TypeError("Pre-egress sanitizer expects text.");
  let sanitized = value;
  for (const pattern of SECRET_PATTERNS) sanitized = sanitized.replace(pattern, REDACTION);
  return maskHighEntropyTokens(sanitized);
}

export function sanitizePreEgressPayload<T>(payload: T): T {
  if (typeof payload === "string") return sanitizePreEgress(payload) as T;
  if (Array.isArray(payload)) return payload.map((item) => sanitizePreEgressPayload(item)) as T;
  if (payload && typeof payload === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(payload as Record<string, unknown>)) {
      if (/^(?:api[_-]?key|password|passwd|secret|token|authorization|private[_-]?key)$/i.test(key)) {
        output[key] = REDACTION;
      } else {
        output[key] = sanitizePreEgressPayload(item);
      }
    }
    return output as T;
  }
  return payload;
}
