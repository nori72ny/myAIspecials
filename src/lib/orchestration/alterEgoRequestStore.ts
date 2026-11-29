import { AsyncLocalStorage } from "node:async_hooks";
import {
  DEFAULT_ALTER_EGO_PERSONA_ID,
  resolveAlterEgoPersonaId,
  type AlterEgoPersonaId,
} from "../../services/alterEgoPersona.js";

// Request-scoped alter-ego mode flag (design: ALTER_EGO_MODE_DESIGN
// 2026-11-27). The client bridge sends `alterEgoMode: true` — a boolean
// marker only, carrying no personal data — when the owner has the
// alter-ego mode toggle on; the persona instruction itself lives in
// code (alterEgoPersona.ts) and is appended server-side by the answer
// quality policy. Mirrors activeContextRequestStore's discipline: only
// the literal boolean true enables the mode, anything else is off.
//
// Persona selection (owner instruction 2026-11-29): the bridge also
// sends `alterEgoPersona` — the bare id of the persona the owner
// selected in settings ('standard' | 'calm-capable'). The store keeps
// it next to the flag so every instruction builder in the request
// (full, route-2, route-3 compact, research synthesis) assembles the
// SAME persona. An absent or unknown id resolves to the default
// persona (the owner-specified one), never to "no persona": while the
// mode is on, a persona is always in force.

interface AlterEgoRequestState {
  enabled: boolean;
  personaId: AlterEgoPersonaId;
}

const storage = new AsyncLocalStorage<AlterEgoRequestState>();

function stateFor(value: unknown, personaValue?: unknown): AlterEgoRequestState {
  const enabled = value === true;
  return {
    enabled,
    personaId: enabled ? resolveAlterEgoPersonaId(personaValue) : DEFAULT_ALTER_EGO_PERSONA_ID,
  };
}

export function enterAlterEgoMode(value: unknown, personaValue?: unknown): void {
  try {
    storage.enterWith(stateFor(value, personaValue));
  } catch {
    // Cloudflare workerd may expose node:async_hooks without supporting
    // AsyncLocalStorage.enterWith(). Alter-ego mode is optional, so an
    // unsupported runtime continues with the mode off instead of
    // turning /api/chat into a 500 (same fallback as active context).
  }
}

export function withAlterEgoMode<T>(value: unknown, callback: () => T, personaValue?: unknown): T {
  return storage.run(stateFor(value, personaValue), callback);
}

export function isAlterEgoMode(): boolean {
  return storage.getStore()?.enabled === true;
}

/**
 * The persona selected for this request. Meaningful only while the
 * mode is on (every persona consumer checks isAlterEgoMode first);
 * with no state entered — or the mode off — it returns the default
 * persona, so a caller can never observe "on but persona-less".
 */
export function getAlterEgoPersonaId(): AlterEgoPersonaId {
  const state = storage.getStore();
  return state && state.enabled ? state.personaId : DEFAULT_ALTER_EGO_PERSONA_ID;
}
