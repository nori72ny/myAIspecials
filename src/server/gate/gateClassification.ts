/**
 * Gate (門番) shadow-wiring classifications.
 *
 * Shadow only: a classification labels an outbound route for observation.
 * It never blocks, rewrites, or reroutes the real request. Enforce is a
 * separate, later approval and is deliberately not represented here.
 */
export const GATE_CLASSIFICATIONS = [
  "model-inference",
  "search",
  "ai-news",
  "voice",
  "image",
  "auth",
  "mcp",
  "github-dispatch",
  "oidc-jwks",
  "db-connect",
  "command-classify",
] as const;

export type GateClassification = (typeof GATE_CLASSIFICATIONS)[number];

/**
 * Origins already known for a classification. An origin outside this table
 * is recorded with reason code `origin-unregistered` in shadow mode; it is
 * NOT blocked. Classifications whose origins are env-derived (auth, mcp,
 * model providers, search providers) intentionally have no static entry
 * yet: registering them is part of the staged wiring, and until then every
 * observation for them is honestly reported as unregistered rather than
 * silently treated as approved.
 */
export const GATE_KNOWN_ORIGINS: Readonly<Record<GateClassification, readonly string[]>> = {
  "model-inference": [],
  search: [],
  "ai-news": [],
  voice: [],
  image: ["https://ai-gateway.vercel.sh"],
  auth: [],
  mcp: [],
  "github-dispatch": ["https://api.github.com"],
  "oidc-jwks": [],
  "db-connect": [],
  "command-classify": [],
};

export type GateReasonCode =
  | "shadow-observed"
  | "origin-unregistered"
  | "invalid-url"
  | "shadow-disabled-config"
  | "shadow-latched-off"
  | "observation-failed"
  | "observation-timeout";
