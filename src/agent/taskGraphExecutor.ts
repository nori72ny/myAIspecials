import { createAgentTaskGraph, getNextRunnableTask, getRunnableTasks, markTaskResult, markTaskRunning, type AgentTask, type AgentTaskGraph } from './agentTaskGraph.js';
import { hasSuccessfulCheckpoint } from './checkpointManager.js';
import type { FileMutationCheckpoint } from './checkpointManager.js';
import type { AgentModelCallTiming } from './agentModelCall.js';

export type ExecutorToolResult = { ok: boolean; artifact?: string; message?: string; mutation?: FileMutationCheckpoint; diagnosticArtifact?: string; modelCallTimings?: readonly AgentModelCallTiming[] };
export type ExecutorTool = (task: { id: string; title: string }, signal?: AbortSignal) => Promise<ExecutorToolResult>;
export type ExecutorOptions = { signal?: AbortSignal };
export type ExecutorVerification = (result: ExecutorToolResult) => Promise<{ ok: boolean; artifact?: string; reason?: string; attempts?: number }>;

/** Typed reason for how a task ended (external-fix 2026-12-17 axis4):
 * callers must not parse free-text messages to tell a thrown exception
 * from a returned failure or a verification rejection. */
export type TaskExecutionReasonCode =
  | 'ok'
  | 'tool_returned_failure'
  | 'tool_threw'
  | 'verification_rejected'
  | 'verification_threw'
  | 'cancelled';

export type TaskExecutionRecord = {
  taskId: string;
  reasonCode: TaskExecutionReasonCode;
  attempt: number;
  toolExecuted: boolean;
  verified: boolean;
  status: 'completed' | 'failed' | 'blocked' | 'cancelled';
  artifact: string;
  verificationAttempts: number;
  resumedFromCheckpoint?: boolean;
  mutation?: FileMutationCheckpoint;
  /**
   * The tool's own failure message, set only when the tool itself
   * returned `ok: false` — never for a verification rejection (there
   * the tool ran and produced an artifact that verification refused).
   * Lets callers preserve the tool's reason instead of collapsing
   * every failure into a generic verification code.
   */
  toolFailureMessage?: string;
  /**
   * Diagnostic channel (K-17 target B, design AGENT_K17_FAILED_STEP_
   * ARTIFACT_DESIGN_2026-11-24 §5): the payload a failed tool had
   * already computed when its own gates refused it, carried strictly
   * apart from `artifact`. The dataflow artifact of a failed step
   * stays '' — consumers resolve inputs from `artifact` only,
   * verification never sees this channel, and checkpoints never
   * store it. Only the failure branch below populates it, from the
   * tool result's own diagnostic attachment; a successful result's
   * attachment, if any, is dropped. The run advancer is the only
   * reader, and only to persist it as a diagnostic row.
   */
  diagnosticArtifact?: string;
  /**
   * Observability channel (D7 countermeasure A): the model
   * dispatches the tool made during this task, with their measured
   * durations, carried from the tool result on BOTH branches —
   * unlike the diagnostic artifact above, a step's successful calls
   * are exactly what the timing record exists to account for, so a
   * success carries its timings too. Never affects the outcome;
   * the run advancer is the only reader.
   */
  modelCallTimings?: readonly AgentModelCallTiming[];
};

function markCheckpointedTasksCompleted(graph: AgentTaskGraph, executionId: string): AgentTaskGraph {
  return {
    ...graph,
    tasks: graph.tasks.map((task) => hasSuccessfulCheckpoint(task.id, executionId) ? { ...task, status: 'completed' as const } : task),
  };
}

async function runOneTask(
  graph: AgentTaskGraph,
  task: AgentTask,
  tool: ExecutorTool,
  verify: ExecutorVerification,
  options: ExecutorOptions = {},
): Promise<{ graph: AgentTaskGraph; record: TaskExecutionRecord }> {
  // Cooperative mid-run cancellation (lane3 2026-12-17): checked before
  // the tool starts and again after it settles. A cancelled task is
  // never verified/completed and its artifact is dropped; the signal
  // is also handed to the tool so it can stop its own work. A tool
  // that ignores the signal may still cause side effects — callers
  // must treat that as executed-unknown, not as safely stopped.
  if (options.signal?.aborted) {
    return { graph, record: { taskId: task.id, reasonCode: 'cancelled', attempt: task.attempts, toolExecuted: false, verified: false, status: 'cancelled', artifact: '', verificationAttempts: 0 } };
  }
  let running = markTaskRunning(graph, task.id);
  // Exception containment (agent benchmark 2026-12-17): a tool or
  // verifier that throws instead of returning ok:false used to
  // propagate out of the executor, leaving no record and the step
  // stuck in 'running' in the caller's store. A throw is a tool
  // failure like any other: convert it to a failed record so retry /
  // blocked accounting and the caller's failure code path all apply.
  let result: ExecutorToolResult;
  let toolThrew = false;
  try {
    result = await tool(task, options.signal);
  } catch (error) {
    toolThrew = true;
    // Verbatim message: callers extract the failure code token from
    // it (toolFailureCodeFromMessage), so prefixing would shadow the
    // real code (AGENT_REPOSITORY_WRITE_FAILED etc.).
    result = { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
  if (options.signal?.aborted) {
    return { graph, record: { taskId: task.id, reasonCode: 'cancelled', attempt: task.attempts + 1, toolExecuted: true, verified: false, status: 'cancelled', artifact: '', verificationAttempts: 0 } };
  }
  if (!result.ok) {
    running = markTaskResult(running, task.id, false);
    return { graph: running, record: { taskId: task.id, reasonCode: toolThrew ? 'tool_threw' : 'tool_returned_failure', attempt: task.attempts + 1, toolExecuted: true, verified: false, status: running.tasks.find((candidate) => candidate.id === task.id)?.status === 'blocked' ? 'blocked' : 'failed', artifact: '', verificationAttempts: 0, mutation: result.mutation, ...(result.message !== undefined ? { toolFailureMessage: result.message } : {}), ...(result.diagnosticArtifact !== undefined ? { diagnosticArtifact: result.diagnosticArtifact } : {}), ...(result.modelCallTimings !== undefined ? { modelCallTimings: result.modelCallTimings } : {}) } };
  }

  let verification: { ok: boolean; artifact?: string; reason?: string; attempts?: number };
  let verificationThrew = false;
  try {
    verification = await verify(result);
  } catch (error) {
    verificationThrew = true;
    verification = { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  running = markTaskResult(running, task.id, verification.ok);
  const finalTask = running.tasks.find((candidate) => candidate.id === task.id)!;
  return {
    graph: running,
    record: { taskId: task.id, reasonCode: verification.ok ? 'ok' : verificationThrew ? 'verification_threw' : 'verification_rejected', attempt: task.attempts + 1, toolExecuted: true, verified: verification.ok, status: finalTask.status === 'completed' ? 'completed' : finalTask.status === 'blocked' ? 'blocked' : 'failed', artifact: verification.artifact ?? result.artifact ?? '', verificationAttempts: verification.attempts ?? 0, mutation: result.mutation, ...(result.modelCallTimings !== undefined ? { modelCallTimings: result.modelCallTimings } : {}) },
  };
}

export async function executeNextTask(
  graph: AgentTaskGraph,
  tool: ExecutorTool,
  verify: ExecutorVerification,
  options: ExecutorOptions = {},
): Promise<{ graph: AgentTaskGraph; record?: TaskExecutionRecord }> {
  const task = getNextRunnableTask(graph);
  if (!task) return { graph };
  return runOneTask(graph, task, tool, verify, options);
}

/**
 * Parallel waves over explicit dependsOn (Gemini-fix 2026-12-17): every
 * currently-runnable task (dependencies completed) runs concurrently;
 * dependents wait for the next wave. Without a dependsOn declaration
 * the graph is the old serial chain, so existing callers see identical
 * behaviour. A blocked task stops only its dependents — independent
 * tasks still finish (previously one blocked step halted the graph).
 * Records are appended in task order per wave, deterministically.
 * NOTE: the production advancer/orchestrator path still drives steps
 * serially (artifact chaining via previousText); this executor is the
 * measured parallel core, production wiring is a separate step.
 */
export async function executeTaskGraph(
  goal: string,
  titles: string[],
  tool: ExecutorTool,
  verify: ExecutorVerification,
  options: { dependsOn?: readonly (readonly number[])[]; signal?: AbortSignal } = {},
): Promise<{ graph: AgentTaskGraph; records: TaskExecutionRecord[] }> {
  let graph = createAgentTaskGraph(goal, titles, options.dependsOn);
  const records: TaskExecutionRecord[] = [];
  while (records.length < 20) {
    if (options.signal?.aborted) break;
    const wave = getRunnableTasks(graph).slice(0, 20 - records.length);
    if (wave.length === 0) break;
    // Run the wave concurrently against the same snapshot (each task
    // marks only itself running inside runOneTask, so attempts
    // accounting matches the serial path), then fold results back
    // into the graph in task order.
    const snapshot = graph;
    const outcomes = await Promise.all(wave.map(async (task) => {
      const { record } = await runOneTask(snapshot, task, tool, verify, { signal: options.signal });
      return record;
    }));
    for (const record of outcomes) {
      if (record.status === 'cancelled') { records.push(record); continue; }
      graph = markTaskResult(
        { ...graph, tasks: graph.tasks.map(t => t.id === record.taskId ? { ...t, attempts: record.attempt } : t) },
        record.taskId,
        record.status === 'completed',
      );
      records.push(record);
    }
  }
  return { graph, records };
}

export async function resumeTaskGraph(
  graph: AgentTaskGraph,
  executionId: string,
  tool: ExecutorTool,
  verify: ExecutorVerification,
  options: ExecutorOptions = {},
): Promise<{ graph: AgentTaskGraph; records: TaskExecutionRecord[] }> {
  let resumedGraph = markCheckpointedTasksCompleted(graph, executionId);
  const records: TaskExecutionRecord[] = [];
  while (records.length < 20) {
    const next = getNextRunnableTask(resumedGraph);
    if (!next) break;
    const result = await executeNextTask(resumedGraph, tool, verify, options);
    resumedGraph = result.graph;
    if (!result.record) break;
    records.push(result.record);
    if (result.record.status === 'blocked' || result.record.status === 'cancelled') break;
  }
  return { graph: resumedGraph, records };
}
