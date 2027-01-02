// $0監視: 証拠期限の接近/超過と失敗ワークフロー検知。
// 根拠: SCHEDULE_ZERO_COST_CHECK_2026-12-24.md（公開リポジトリ standard runner のみ、
// artifactなし、ログに個人情報・秘密を出さない）。Vercel Cronは使わない。
// 異常時は終了コード1（ジョブ失敗）で可視化し、無言失敗にしない。fail closed。

export const DEFAULT_DEADLINES = [
  { id: "cloudflare-candidate-evidence", label: "Cloudflare候補証拠", dueDate: "2026-12-29" },
  { id: "main-route-image-price-evidence", label: "主経路・画像価格証拠", dueDate: "2026-12-31" },
];

// 監視対象は名前だけでなくワークフローファイル名で特定する。
// 真因（2026-12-24 run#1）: 全ワークフロー直近50件取得では、93ワークフロー・高頻度pushのため
// 約4時間前の対象runが50件の外へ押し出され「完了runが見つからない」になった。
// 対象ワークフロー単体のrunsエンドポイントで取得すれば押し出しは起きない。
export const DEFAULT_WATCHED_WORKFLOWS = [
  { name: "Verify free model evidence", file: "verify-free-model.yml" },
];

const DAY_MS = 86_400_000;

// ログへ出す文字列は安全な文字だけに落とす（公開リポジトリのログは公開される）
export function sanitizeForLog(value, maxLen = 80) {
  return String(value ?? "")
    .replace(/[^\p{L}\p{N} _.\-/:()・、]/gu, "?")
    .slice(0, maxLen);
}

function parseDateOnly(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const ms = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

// now: Date / ISO文字列。日数差はUTC日付単位で数える（JST 09:17実行でも安定）。
export function evaluateMonitor({
  now = new Date(),
  deadlines = DEFAULT_DEADLINES,
  workflowRuns = null, // [{name, conclusion, status, createdAt}] / null=未取得
  watchedWorkflows = DEFAULT_WATCHED_WORKFLOWS,
  warnDays = 7,
  failDays = 3,
} = {}) {
  const findings = [];
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  if (!Number.isFinite(nowMs)) {
    return { ok: false, findings: [{ level: "fail", code: "invalid_now", message: "現在時刻が不正" }] };
  }
  const todayMs = Math.floor(nowMs / DAY_MS) * DAY_MS;

  if (!Array.isArray(deadlines) || deadlines.length === 0) {
    findings.push({ level: "fail", code: "no_deadlines", message: "期限設定が空（fail closed）" });
  } else {
    for (const d of deadlines) {
      const dueMs = parseDateOnly(d?.dueDate);
      const label = sanitizeForLog(d?.label || d?.id || "期限");
      if (dueMs === null) {
        findings.push({ level: "fail", code: "invalid_deadline", message: `${label}: 期限日が不正` });
        continue;
      }
      const daysLeft = Math.round((dueMs - todayMs) / DAY_MS);
      if (daysLeft < 0) {
        findings.push({ level: "fail", code: "deadline_overdue", message: `${label}: 期限超過 ${-daysLeft}日 (${d.dueDate})` });
      } else if (daysLeft <= failDays) {
        findings.push({ level: "fail", code: "deadline_approaching", message: `${label}: 期限まで${daysLeft}日 (${d.dueDate})` });
      } else if (daysLeft <= warnDays) {
        findings.push({ level: "warn", code: "deadline_warn", message: `${label}: 期限まで${daysLeft}日 (${d.dueDate})` });
      } else {
        findings.push({ level: "ok", code: "deadline_ok", message: `${label}: 期限まで${daysLeft}日 (${d.dueDate})` });
      }
    }
  }

  // 失敗ワークフロー検知: 未取得(null)は無言にせず fail closed
  if (workflowRuns === null) {
    findings.push({ level: "fail", code: "runs_unavailable", message: "ワークフロー実行結果を取得できない（fail closed）" });
  } else if (!Array.isArray(workflowRuns)) {
    findings.push({ level: "fail", code: "runs_invalid", message: "ワークフロー実行結果の形式が不正" });
  } else {
    for (const watched of watchedWorkflows) {
      const name = typeof watched === "string" ? watched : watched?.name;
      const runs = workflowRuns
        .filter((r) => r && r.name === name && r.status === "completed")
        .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
      const safeName = sanitizeForLog(name);
      if (runs.length === 0) {
        findings.push({ level: "fail", code: "workflow_no_runs", message: `${safeName}: 完了runが見つからない` });
      } else if (!Number.isFinite(Date.parse(runs[0].createdAt || "")) || nowMs - Date.parse(runs[0].createdAt) > 36 * 3_600_000) {
        findings.push({ level: "fail", code: "workflow_stale", message: `${safeName}: 直近完了runが36時間より古い（schedule停止の疑い）` });
      } else if (runs[0].conclusion !== "success") {
        findings.push({
          level: "fail",
          code: "workflow_failed",
          message: `${safeName}: 直近runが ${sanitizeForLog(runs[0].conclusion || "unknown", 30)}`,
        });
      } else {
        findings.push({ level: "ok", code: "workflow_ok", message: `${safeName}: 直近run成功` });
      }
    }
  }

  return { ok: !findings.some((f) => f.level === "fail"), findings };
}

export function formatReport(result) {
  return result.findings
    .map((f) => `[${f.level.toUpperCase()}] ${sanitizeForLog(f.message, 160)}`)
    .join("\n");
}

// --- CLI（GitHub Actions内でのみ想定。隔離実行では --runs-json で合成入力） ---
export async function fetchWorkflowRuns({ repo, token, watchedWorkflows = DEFAULT_WATCHED_WORKFLOWS, fetchImpl = fetch }) {
  const all = [];
  for (const watched of watchedWorkflows) {
    const file = typeof watched === "string" ? null : watched?.file;
    if (!file || !/^[A-Za-z0-9._-]+\.ya?ml$/.test(file)) throw new Error("watched workflow file invalid");
    const res = await fetchImpl(
      `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(file)}/runs?per_page=5&status=completed`,
      { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" } },
    );
    if (!res.ok) throw new Error(`runs fetch failed: HTTP ${res.status}`);
    const body = await res.json();
    for (const r of body.workflow_runs ?? []) {
      all.push({ name: r.name, conclusion: r.conclusion, status: r.status, createdAt: r.created_at });
    }
  }
  return all;
}

async function main(argv = process.argv.slice(2), env = process.env) {
  let workflowRuns = null;
  const runsIdx = argv.indexOf("--runs-json");
  try {
    if (runsIdx >= 0 && argv[runsIdx + 1]) {
      const { readFile } = await import("node:fs/promises");
      workflowRuns = JSON.parse(await readFile(argv[runsIdx + 1], "utf8"));
    } else if (env.GITHUB_REPOSITORY && env.GITHUB_TOKEN) {
      workflowRuns = await fetchWorkflowRuns({ repo: env.GITHUB_REPOSITORY, token: env.GITHUB_TOKEN });
    }
  } catch {
    workflowRuns = null; // 取得失敗は fail closed（詳細・秘密はログに出さない）
  }
  const result = evaluateMonitor({
    now: env.MONITOR_NOW || new Date(),
    workflowRuns,
  });
  console.log(formatReport(result));
  console.log(result.ok ? "MONITOR OK" : "MONITOR FAIL");
  process.exitCode = result.ok ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
