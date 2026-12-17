import type { CheckpointState } from './checkpointManager.js';
import { loadCheckpointsFromIndexedDB } from './indexedDbCheckpointStore.js';
import { stripOrphanCitationMarkerLines } from './agentCitationMarkers.js';

/**
 * Shared checkpoint load for the two on-screen consumers (the
 * workspace's saved-results list and the board's merged entries).
 * Both mount together and both need the same list; concurrent calls
 * share one in-flight read of the store instead of racing two reads.
 * Nothing is cached past the in-flight window — a later call always
 * re-reads — and a save invalidates explicitly, so a fresh completion
 * is never hidden by sharing.
 */
let inFlightLoad: Promise<CheckpointState[]> | null = null;

export function loadSharedCheckpoints(options?: { force?: boolean }): Promise<CheckpointState[]> {
  if (options?.force) inFlightLoad = null;
  if (inFlightLoad) return inFlightLoad;
  const promise = loadCheckpointsFromIndexedDB();
  inFlightLoad = promise;
  void promise.finally(() => { if (inFlightLoad === promise) inFlightLoad = null; }).catch(() => undefined);
  return promise;
}

export function invalidateSharedCheckpoints(): void {
  inFlightLoad = null;
}

/**
 * Board entries for runs whose results were saved on this device
 * (external audit 2026-12-07, agent item 3).
 *
 * The state inconsistency the audit measured: when a browser-driven
 * run completes, the workspace saves the result into the on-device
 * checkpoint store and tells the user 「結果を端末内に保存しました」 —
 * but the task board (「これまでの作業」) lists only server runs
 * visible under the current auth binding. The browser binding is
 * derived from the plan token (sha256 of the token), and the plan is
 * consumed and cleared when the run is created, so after completion
 * no credential the user still holds can list that run: the board
 * stayed empty for every ordinary user while the screen claimed a
 * save. The two stores now feed one list: the board merges the
 * on-device saved results (this module's conversion of the run
 * checkpoints) with the server runs, deduplicated by run id, so
 * "saved" and "listed" are the same fact.
 */

export type AgentBoardLocalEntry = {
  runId: string;
  title: string;
  createdAt: number;
  /** The saved artifact body, verbatim (an envelope JSON or text). */
  artifact: string;
  /** Human-readable rendering of the artifact for the detail view. */
  displayText: string;
};

const MAX_BOARD_LOCAL_DISPLAY_CHARS = 6_000;

/**
 * Renders a saved artifact for reading: a document envelope shows its
 * composed content, a research sources artifact shows the source list
 * (title + URL per source), anything else shows as-is. Bounded; the
 * raw artifact stays available on the entry for exactness.
 */
export function boardLocalEntryDisplayText(artifact: string): string {
  const trimmed = artifact.trim();
  try {
    const parsed = JSON.parse(trimmed) as {
      kind?: unknown;
      content?: unknown;
      body?: unknown;
      sources?: unknown;
    };
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.content === 'string' && parsed.content.trim()) {
        return truncateDisplayText(stripOrphanCitationMarkerLines(parsed.content));
      }
      const sourceLines: string[] = [];
      if (Array.isArray(parsed.sources)) {
        for (const entry of parsed.sources) {
          if (!entry || typeof entry !== 'object') continue;
          const title = typeof (entry as { title?: unknown }).title === 'string' ? (entry as { title: string }).title : '';
          const url = typeof (entry as { url?: unknown }).url === 'string' ? (entry as { url: string }).url : '';
          if (title || url) sourceLines.push(`- ${title}${url ? ` (${url})` : ''}`);
        }
      }
      // Answer envelope (kind 'agent-answer'): the composed body is
      // the result; the sources are its evidence. Showing only the
      // source list (the previous behaviour) hid the answer itself
      // behind a wall of long URLs (production defect 2026-12-17).
      if (typeof parsed.body === 'string' && parsed.body.trim()) {
        const body = stripOrphanCitationMarkerLines(parsed.body.trim());
        const bodyHasSources = /^\s*(?:#{1,6}\s*)?(?:\*\*)?(?:出典|調べた出典)(?:\*\*)?\s*[:：]?\s*$/m.test(body);
        const parts = bodyHasSources || sourceLines.length === 0
          ? [body]
          : [body, '', '調べた出典:', ...sourceLines];
        return truncateDisplayText(parts.join('\n'));
      }
      if (sourceLines.length > 0) {
        return truncateDisplayText(['調べた出典:', ...sourceLines].join('\n'));
      }
    }
  } catch {
    // Not JSON: fall through to the verbatim text.
  }
  return truncateDisplayText(stripOrphanCitationMarkerLines(trimmed));
}

/**
 * Bounds the display text. The cut can land right after a citation
 * marker line, so the orphan sweep runs again after slicing; a
 * truncated text says so instead of ending mid-thought silently.
 */
function truncateDisplayText(text: string): string {
  if (text.length <= MAX_BOARD_LOCAL_DISPLAY_CHARS) return text;
  return `${stripOrphanCitationMarkerLines(text.slice(0, MAX_BOARD_LOCAL_DISPLAY_CHARS))}\n…（以下省略）`;
}

/**
 * The board-visible local entries from the on-device checkpoint
 * store: only the run checkpoints the workspace writes on completion
 * (executionId 'agent-run', taskId = the run id), newest first, one
 * entry per run (the latest save wins).
 */
export function boardLocalEntriesFromCheckpoints(
  checkpoints: readonly CheckpointState[],
): AgentBoardLocalEntry[] {
  const byRun = new Map<string, CheckpointState>();
  for (const checkpoint of checkpoints) {
    if (checkpoint.executionId !== 'agent-run') continue;
    if (typeof checkpoint.taskId !== 'string' || !checkpoint.taskId.startsWith('run-')) continue;
    if (checkpoint.status !== 'completed' && checkpoint.status !== 'self_fixed') continue;
    const current = byRun.get(checkpoint.taskId);
    if (!current || checkpoint.createdAt > current.createdAt) byRun.set(checkpoint.taskId, checkpoint);
  }
  return [...byRun.values()]
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((checkpoint) => ({
      runId: checkpoint.taskId,
      title: checkpoint.title?.trim() || '保存した結果',
      createdAt: checkpoint.createdAt,
      artifact: checkpoint.artifact,
      displayText: boardLocalEntryDisplayText(checkpoint.artifact),
    }));
}
