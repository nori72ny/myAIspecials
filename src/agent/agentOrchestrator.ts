import express, { type Router } from 'express';
import { executeToolWithPermission, type ToolExecutionContext, type ToolName, type ToolParams } from './toolRegistry.js';
import { verifyAndSelfFixArtifact } from './autoVerificationEngine.js';
import { verifyBeforeReportingCompletion } from './completionVerificationGate.js';
import { getCheckpoint, rollbackToCheckpoint, saveCheckpoint } from './checkpointManager.js';
import { compactAgentContext } from './contextCompaction.js';
import { evaluateAgentOperation, MAX_AGENT_TASK_STEPS } from './agentContracts.js';
import { createAgentTaskGraph, type AgentTaskGraph } from './agentTaskGraph.js';
import { executeNextTask, resumeTaskGraph } from './taskGraphExecutor.js';
import { assertCanReportCompleted } from './taskExecutionGate.js';
import { agentApprovalConfigured, authenticateAgentRequest, consumeApproval, issueApproval, type AgentApprovalOperation } from './agentApproval.js';
import { AgentRunSession } from './agentRunContract.js';
import { createOriginChatRateLimiter, requireSafeOriginChatRequest } from '../server/originSecurity.js';

type AgentStep = { id: string; title: string; status: 'queued' | 'running' | 'awaiting_approval' | 'completed' | 'aborted'; detail: string };
const sse = (res: express.Response, payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
const PLAN_TITLES = ['Goal analysis', 'Task decomposition', 'Self-critique', 'Execution', 'Verification'];
const buildPlan = (goal: string): AgentStep[] => PLAN_TITLES.map((title, index) => ({ id: title.toLowerCase().replaceAll(' ', '-'), title, status: index === 0 ? 'running' : 'queued', detail: index === 0 ? `目標: ${goal.slice(0, 180)}` : index === 1 ? '成果条件・依存関係・実行順序を分解' : index === 2 ? '抜け漏れ、リスク、前提を再点検' : index === 3 ? '安全契約を通過した登録済みツールだけを実行' : '成果物を機械的に検証し、失敗時はbounded repair' }));
const TOOL_NAMES: readonly ToolName[] = ['code_interpreter', 'document_generator', 'web_search_grounding', 'image_prompt_compiler', 'repository_explorer', 'file_reader', 'file_writer', 'verification_runner'];
const isToolName = (value: unknown): value is ToolName => typeof value === 'string' && TOOL_NAMES.includes(value as ToolName);
const toTaskGraph = (goal: string): AgentTaskGraph => createAgentTaskGraph(goal, PLAN_TITLES);
const createExecutionId = () => `exec-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

function operationFromRequest(body: Record<string, unknown>): AgentApprovalOperation | null {
  const action = body.action;
  if (action !== 'execute' && action !== 'resume' && action !== 'rollback') return null;
  if ((action === 'execute' || action === 'resume') && !isToolName(body.toolName)) return null;
  if ((action === 'rollback' || action === 'resume') && (typeof body.checkpointId !== 'string' || !body.checkpointId)) return null;
  return {
    action,
    ...(action === 'execute' || action === 'resume' ? { toolName: body.toolName as string, params: body.params ?? {} } : {}),
    ...(action === 'rollback' || action === 'resume' ? { checkpointId: body.checkpointId as string } : {}),
  };
}

function requireAuthenticatedApproval(req: express.Request, operation: AgentApprovalOperation): boolean {
  const token = req.body?.approvalToken;
  return typeof token === 'string' && token.length <= 200 && authenticateAgentRequest(req) && consumeApproval(token, operation);
}

export function createAgentOrchestratorRouter(
  deps: { searchFetchImpl?: ToolExecutionContext['searchFetchImpl'] } = {},
): Router {
  const router = express.Router();

  // Same baseline guards as the v3 router and the other provider-consuming
  // routes (security audit 2026-11-08): the legacy /api/agent prefix was the
  // only POST surface without the shared Origin gate and rate limiter. The
  // limiter sits inside the router, mirroring createAgentOrchestratorV3Router.
  // Operator server-to-server calls carry no Origin header and pass the gate
  // unchanged; execution still requires the authenticated one-time approval.
  // N-04: 無スコープ配線だと後段の /health・/sites・MCP等へも
  // ガードが漏れるため、legacy agent の prefix だけに限定する。
  router.use('/api/agent', requireSafeOriginChatRequest());
  router.use('/api/agent', createOriginChatRateLimiter(Date.now, ['POST']));

  router.post('/api/agent/approval', (req, res) => {
    if (!agentApprovalConfigured()) return res.status(503).json({ ok: false, code: 'AGENT_APPROVAL_NOT_CONFIGURED' });
    if (!authenticateAgentRequest(req)) return res.status(401).json({ ok: false, code: 'AGENT_AUTHENTICATION_REQUIRED' });
    const operation = operationFromRequest((req.body ?? {}) as Record<string, unknown>);
    if (!operation) return res.status(400).json({ ok: false, code: 'INVALID_APPROVAL_OPERATION' });
    const decision = evaluateAgentOperation('execute', true);
    if (!decision.allowed) return res.status(403).json({ ok: false, code: 'AGENT_APPROVAL_POLICY_BLOCKED', message: decision.reason });
    return res.status(201).json({ ok: true, approvalToken: issueApproval(operation), expiresInMs: 120000 });
  });

  router.post('/api/agent', (req, res) => {
    const { goal, action, toolName, params, checkpointId } = req.body ?? {};
    if (action === 'rollback') {
      if (typeof checkpointId !== 'string' || !checkpointId) return res.status(400).json({ code: 'INVALID_CHECKPOINT' });
      const operation: AgentApprovalOperation = { action: 'rollback', checkpointId };
      if (!requireAuthenticatedApproval(req, operation)) return res.status(403).json({ ok: false, code: 'AGENT_AUTHENTICATED_APPROVAL_REQUIRED' });
      const decision = evaluateAgentOperation('execute', true);
      if (!decision.allowed) return res.status(403).json({ ok: false, code: 'AGENT_EXECUTION_APPROVAL_REQUIRED', message: decision.reason });
      void rollbackToCheckpoint(checkpointId).then((checkpoint) => {
        if (!res.headersSent) return res.status(200).json({ ok: true, checkpoint });
        return undefined;
      }).catch((error) => {
        const code = error instanceof Error ? error.message : 'CHECKPOINT_ROLLBACK_FAILED';
        const status = code === 'CHECKPOINT_NOT_FOUND' ? 404 : code === 'CHECKPOINT_ROLLBACK_UNSUPPORTED' || code === 'CHECKPOINT_STATE_CHANGED' ? 409 : 422;
        if (!res.headersSent) return res.status(status).json({ ok: false, code });
        return undefined;
      });
      return undefined;
    }
    if (action === 'resume') {
      if (typeof checkpointId !== 'string' || !checkpointId) return res.status(400).json({ code: 'INVALID_CHECKPOINT' });
      const checkpoint = getCheckpoint(checkpointId);
      if (!checkpoint) return res.status(404).json({ code: 'CHECKPOINT_NOT_FOUND' });
      if (checkpoint.status !== 'completed' && checkpoint.status !== 'self_fixed') return res.status(409).json({ code: 'CHECKPOINT_NOT_RESUMABLE' });
      if (!isToolName(toolName)) return res.status(400).json({ code: 'INVALID_TOOL' });
      const operation: AgentApprovalOperation = { action: 'resume', toolName, params: params ?? {}, checkpointId };
      if (!requireAuthenticatedApproval(req, operation)) return res.status(403).json({ ok: false, code: 'AGENT_AUTHENTICATED_APPROVAL_REQUIRED' });
      const decision = evaluateAgentOperation('execute', true);
      if (!decision.allowed) return res.status(403).json({ ok: false, code: 'AGENT_EXECUTION_APPROVAL_REQUIRED', message: decision.reason });
      const executionApproval = { approved: true, costInUSD: 0, safetyPolicyPassed: true };
      void (async () => {
        try {
          const runTool = async (name: ToolName, input: ToolParams) => executeToolWithPermission(name, input, executionApproval, { searchFetchImpl: deps.searchFetchImpl });
          const graph: AgentTaskGraph = { goal: `resume ${toolName}`, tasks: [{ id: checkpoint.taskId, title: toolName, dependsOn: [], status: 'queued', attempts: 0, maxAttempts: 3 }] };
          const execution = await resumeTaskGraph(graph, checkpoint.executionId, async () => runTool(toolName, (params ?? {}) as ToolParams), async (result) => result.artifact
            ? verifyAndSelfFixArtifact(result.artifact, toolName, runTool, (params ?? {}) as ToolParams)
            : { ok: false, artifact: '', attempts: 0, selfFixed: false, issues: ['empty'] as const, diagnosis: 'No artifact was produced.' });
          if (!res.headersSent) return res.status(200).json({ ok: true, resumed: true, checkpoint, execution });
        } catch (error) {
          const code = error instanceof Error ? error.message : 'RESUME_FAILED';
          if (!res.headersSent) return res.status(403).json({ ok: false, code, message: 'Resume was blocked by the permission or execution gate.' });
        }
      })();
      return undefined;
    }
    if (action === 'execute') {
      if (!isToolName(toolName)) return res.status(400).json({ code: 'INVALID_TOOL' });
      const operation: AgentApprovalOperation = { action: 'execute', toolName, params: params ?? {} };
      if (!requireAuthenticatedApproval(req, operation)) return res.status(403).json({ ok: false, code: 'AGENT_AUTHENTICATED_APPROVAL_REQUIRED' });
      const decision = evaluateAgentOperation('execute', true);
      if (!decision.allowed) return res.status(403).json({ ok: false, code: 'AGENT_EXECUTION_APPROVAL_REQUIRED', message: decision.reason });
      const executionId = typeof req.body?.executionId === 'string' && req.body.executionId.length <= 120 ? req.body.executionId : createExecutionId();
      const toolParams = (params ?? {}) as ToolParams;
      const executionApproval = { approved: true, costInUSD: 0, safetyPolicyPassed: true };
      void (async () => {
        try {
          const runTool = async (name: ToolName, input: ToolParams) => executeToolWithPermission(name, input, executionApproval, { searchFetchImpl: deps.searchFetchImpl });
          const graph = createAgentTaskGraph(`execute ${toolName}`, [toolName]);
          const execution = await executeNextTask(graph, async () => runTool(toolName, toolParams), async (result) => result.artifact
            ? verifyAndSelfFixArtifact(result.artifact, toolName, runTool, toolParams)
            : { ok: false, artifact: '', attempts: 0, selfFixed: false, issues: ['empty'] as const, diagnosis: 'No artifact was produced.' });
          const record = execution.record;
          const finalTask = execution.graph.tasks[0];
          if (!record?.toolExecuted || !record.verified || record.status !== 'completed' || finalTask.status !== 'completed') {
            if (!res.headersSent) return res.status(422).json({ ok: false, code: 'ARTIFACT_VERIFICATION_FAILED', execution });
            return;
          }
          if (toolName === 'file_writer') {
            const completionVerification = await verifyBeforeReportingCompletion(process.cwd());
            if (!completionVerification.ok) {
              if (!res.headersSent) return res.status(422).json({ ok: false, code: 'COMPLETION_VERIFICATION_FAILED', completionVerification, execution });
              return;
            }
          }
          assertCanReportCompleted({ state: finalTask.status, verified: record.verified, toolExecuted: record.toolExecuted, repairAttempts: record.verificationAttempts });
          const checkpoint = saveCheckpoint({ taskId: finalTask.id, executionId, status: record.verificationAttempts > 0 ? 'self_fixed' : 'completed', artifact: record.artifact, mutation: record.mutation });
          if (!res.headersSent) return res.status(200).json({ ok: true, tool: toolName, artifact: record.artifact, checkpoint, execution: record, task: finalTask });
        } catch (error) {
          const code = error instanceof Error ? error.message : 'TOOL_EXECUTION_BLOCKED';
          if (!res.headersSent) return res.status(403).json({ ok: false, code, message: 'Tool execution was blocked by the permission or execution gate.' });
        }
      })();
      return undefined;
    }
    if (typeof goal !== 'string' || !goal.trim() || goal.length > 4000) return res.status(400).json({ code: 'INVALID_AGENT_GOAL', message: 'Agent goal is required and must be 1-4000 characters.' });
    const runSession = new AgentRunSession({ timeoutMs: typeof req.body?.timeoutMs === 'number' ? req.body.timeoutMs : undefined });
    runSession.transition('planning');
    res.status(200); res.setHeader('Content-Type', 'text/event-stream; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.setHeader('Connection', 'keep-alive'); res.setHeader('X-Origin-Agent-Run-Id', runSession.runId); res.flushHeaders?.();
    const normalizedGoal = goal.trim(); const steps = buildPlan(normalizedGoal).slice(0, MAX_AGENT_TASK_STEPS); const graph = toTaskGraph(normalizedGoal); let closed = false;
    res.on('close', () => { if (!res.writableEnded) { closed = true; runSession.cancel(); } });
    const emit = (type: string, payload: Record<string, unknown>) => { if (!closed) sse(res, runSession.event(type, payload)); };
    const run = async () => {
      emit('run_started', { deadlineAt: new Date(runSession.deadlineAt).toISOString(), maxSteps: MAX_AGENT_TASK_STEPS });
      for (let i = 0; i < steps.length; i += 1) {
        if (closed) return;
        if (runSession.isExpired()) { runSession.transition('timed_out'); emit('run_timed_out', { code: 'AGENT_RUN_DEADLINE_EXCEEDED' }); res.end(); return; }
        steps[i] = { ...steps[i], status: i === steps.length - 1 ? 'awaiting_approval' : 'running' };
        emit('plan_step', { step: steps[i] }); emit('log', { message: `[${steps[i].title}] ${steps[i].detail}` });
        if (i === 1) { const context = compactAgentContext(normalizedGoal, [{ stepId: 'goal', outcome: 'success', summary: 'Goal normalized and bounded.' }], 'critique assumptions and define executable steps'); emit('context', { context }); emit('artifact', { artifact: `# Agent Plan\n\nGoal\n- ${normalizedGoal}\n\nTask Graph\n- ${graph.tasks.map((task) => `${task.id}: ${task.title}`).join('\n- ')}\n\nExecution Gate\n- Authenticated one-time approval token required\n- Tool Registry + Permission Gate required\n- Local artifact verification + bounded self-fix\n- Context is compacted between steps; raw tool output is not replayed indefinitely\n- Repository mutations require typecheck + test + build before completion is reported\n- Checkpoint created after successful execution\n` }); }
        await new Promise((resolve) => setTimeout(resolve, 120));
      }
      if (!closed) { runSession.transition('awaiting_approval'); emit('done', { message: 'Plan ready. No task is marked completed until an authenticated one-time approval is consumed, an approved tool executes, and verification succeeds.', graph }); res.write('data: [DONE]\n\n'); res.end(); }
    };
    void run(); return undefined;
  });
  router.get('/api/agent/checkpoint/:checkpointId', (req, res) => {
    if (!authenticateAgentRequest(req)) return res.status(401).json({ ok: false, code: 'AGENT_AUTHENTICATION_REQUIRED' });
    const checkpoint = getCheckpoint(req.params.checkpointId);
    return checkpoint ? res.status(200).json({ ok: true, checkpoint }) : res.status(404).json({ code: 'CHECKPOINT_NOT_FOUND' });
  });
  return router;
}
