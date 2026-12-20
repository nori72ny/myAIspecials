import { describe, expect, it } from 'vitest';
import { executeNextTask, executeTaskGraph } from './taskGraphExecutor.js';
import { createAgentTaskGraph } from './agentTaskGraph.js';

const okVerify = async () => ({ ok: true });

describe('agent cancel / parallel (lane3)', () => {
  it('pre-aborted: tool never runs, record cancelled', async () => {
    const ac = new AbortController(); ac.abort();
    let ran = 0;
    const { record } = await executeNextTask(createAgentTaskGraph('g', ['a']),
      async () => { ran += 1; return { ok: true }; }, okVerify, { signal: ac.signal });
    expect(ran).toBe(0);
    expect(record?.status).toBe('cancelled');
    expect(record?.reasonCode).toBe('cancelled');
  });
  it('mid-run abort: not verified, artifact dropped, graph unchanged', async () => {
    const ac = new AbortController();
    let verified = 0;
    const graph = createAgentTaskGraph('g', ['a']);
    const { graph: after, record } = await executeNextTask(graph,
      async () => { ac.abort(); return { ok: true, artifact: 'X' }; },
      async () => { verified += 1; return { ok: true }; }, { signal: ac.signal });
    expect(verified).toBe(0);
    expect(record?.status).toBe('cancelled');
    expect(record?.artifact).toBe('');
    expect(after.tasks[0].status).toBe('queued');
  });
  it('parallel wave: independent tasks overlap, dependent waits', async () => {
    const order: string[] = [];
    let active = 0; let maxActive = 0;
    const { records } = await executeTaskGraph('g', ['a', 'b', 'c'],
      async (task) => {
        active += 1; maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 20));
        active -= 1; order.push(task.id);
        return { ok: true, artifact: task.id };
      }, okVerify, { dependsOn: [[], [], [0, 1]] });
    expect(maxActive).toBe(2);
    expect(order[2]).toBe('task-3');
    expect(records.map((r) => r.status)).toEqual(['completed', 'completed', 'completed']);
  });
  it('abort between waves stops remaining tasks', async () => {
    const ac = new AbortController();
    const { records } = await executeTaskGraph('g', ['a', 'b'],
      async () => { ac.abort(); return { ok: true }; }, okVerify, { signal: ac.signal });
    expect(records).toHaveLength(1);
    expect(records[0].status).toBe('cancelled');
  });
});
