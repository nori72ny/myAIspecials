import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateMonitor, sanitizeForLog, formatReport, DEFAULT_DEADLINES } from "./origin-monitor.mjs";

const okRuns = [{ name: "Verify free model evidence", conclusion: "success", status: "completed", createdAt: "2026-12-24T00:00:00Z" }];

test("期限が遠く直近run成功なら ok", () => {
  const r = evaluateMonitor({ now: "2026-12-01T00:17:00Z", workflowRuns: okRuns });
  assert.equal(r.ok, true);
});

test("期限接近（3日以内）は fail で可視化", () => {
  const r = evaluateMonitor({ now: "2026-12-27T00:17:00Z", workflowRuns: okRuns });
  assert.equal(r.ok, false);
  assert.ok(r.findings.some((f) => f.code === "deadline_approaching"));
});

test("期限超過は fail", () => {
  const r = evaluateMonitor({ now: "2027-01-05T00:17:00Z", workflowRuns: okRuns });
  assert.equal(r.ok, false);
  assert.equal(r.findings.filter((f) => f.code === "deadline_overdue").length, 2);
});

test("警告帯（4〜7日）は warn だが ok のまま", () => {
  const r = evaluateMonitor({
    now: "2026-12-23T00:17:00Z",
    deadlines: [DEFAULT_DEADLINES[0]], // 12-29まで6日
    workflowRuns: okRuns,
  });
  assert.equal(r.ok, true);
  assert.ok(r.findings.some((f) => f.level === "warn"));
});

test("直近run失敗は fail、古い失敗より新しい成功が勝つ", () => {
  const failed = evaluateMonitor({
    now: "2026-12-01T00:17:00Z",
    workflowRuns: [{ name: "Verify free model evidence", conclusion: "failure", status: "completed", createdAt: "2026-12-01T00:00:00Z" }],
  });
  assert.equal(failed.ok, false);
  const recovered = evaluateMonitor({
    now: "2026-12-01T00:17:00Z",
    workflowRuns: [
      { name: "Verify free model evidence", conclusion: "failure", status: "completed", createdAt: "2026-11-30T00:00:00Z" },
      { name: "Verify free model evidence", conclusion: "success", status: "completed", createdAt: "2026-12-01T00:00:00Z" },
    ],
  });
  assert.equal(recovered.ok, true);
});

test("run未取得・run無し・期限設定空は fail closed（無言失敗にしない）", () => {
  assert.equal(evaluateMonitor({ now: "2026-12-01T00:17:00Z", workflowRuns: null }).ok, false);
  assert.equal(evaluateMonitor({ now: "2026-12-01T00:17:00Z", workflowRuns: [] }).ok, false);
  assert.equal(evaluateMonitor({ now: "2026-12-01T00:17:00Z", deadlines: [], workflowRuns: okRuns }).ok, false);
  assert.equal(evaluateMonitor({ now: "not-a-date", workflowRuns: okRuns }).ok, false);
});

test("ログ用サニタイズ: 秘密様・改行注入を落とす", () => {
  const s = sanitizeForLog("token=abc\n::error::x@y.z");
  assert.ok(!s.includes("\n") && !s.includes("=") && !s.includes("@"));
  const report = formatReport(evaluateMonitor({
    now: "2026-12-01T00:17:00Z",
    deadlines: [{ id: "x", label: "a\nb=c", dueDate: "2027-06-01" }],
    workflowRuns: okRuns,
  }));
  assert.ok(!report.includes("b=c"));
});

import { fetchWorkflowRuns } from "./origin-monitor.mjs";

test("真因再現: 全体50件に対象が無いと no_runs、対象単体取得では失敗runを検出", async () => {
  const others = Array.from({length:50},(_,i)=>({name:`Other ${i}`,conclusion:"success",status:"completed",createdAt:"2026-12-24T10:00:00Z"}));
  const r1 = evaluateMonitor({ now:"2026-12-24T10:09:52Z", workflowRuns: others });
  assert.ok(r1.findings.some(f=>f.code==="workflow_no_runs"));
  let url="";
  const runs = await fetchWorkflowRuns({ repo:"nori72ny/myAIspecials", token:"x", fetchImpl: async(u)=>{url=u; return {ok:true,json:async()=>({workflow_runs:[{name:"Verify free model evidence",conclusion:"failure",status:"completed",created_at:"2026-12-24T06:11:08Z"}]})};} });
  assert.ok(url.includes("/actions/workflows/verify-free-model.yml/runs?per_page=5&status=completed"));
  const r2 = evaluateMonitor({ now:"2026-12-24T10:09:52Z", workflowRuns: runs });
  assert.ok(r2.findings.some(f=>f.code==="workflow_failed"));
});

test("直近完了runが36時間より古ければ stale で fail", () => {
  const r = evaluateMonitor({ now:"2026-12-24T10:00:00Z", workflowRuns:[{name:"Verify free model evidence",conclusion:"success",status:"completed",createdAt:"2026-12-22T00:00:00Z"}] });
  assert.ok(r.findings.some(f=>f.code==="workflow_stale"));
});
