#!/usr/bin/env bash
# Public, credential-free CI checkout only: reproduce the worker's full test check.
set -euo pipefail
root=$(pwd -P)
verify_root=$(mktemp -d)
name="origin-coding-parity-${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-1}-$$"
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  rm -rf "$verify_root"
}
trap cleanup EXIT INT TERM
node --import tsx --input-type=module -e '
  import { copyTrustedCodingCheckoutV14 } from "./src/agent/codingWorkerCheckoutV14.ts";
  await copyTrustedCodingCheckoutV14(process.cwd(), process.argv[1]);
' "$verify_root"
# Timeout raised 300s -> 420s (2026-11-22): the full suite's wall time in the
# 2-CPU isolated container sits at the 300s ceiling (jsdom environment setup
# dominates, ~550s total across files); measured suite growth is structural,
# not from any single change. 420s restores ~40% headroom without weakening
# any test.
# Timeout raised 420s -> 600s (2026-11-29): the suite outgrew 420s again —
# PR #1600's isolated-session run was killed at the limit twice with zero
# assertion failures in the log. Same structural growth as 2026-11-22, not a
# single change. 600s restores headroom without weakening any test; sharding
# the parity suite is the tracked structural follow-up (defect register).
PARITY_TIMEOUT_SEC=600
# DR-T02 (defect register §6, measurement design 2026-11-29): record every
# run's wall time and test counts so the limit's usage is visible BEFORE
# the next exceedance, instead of being discovered by it. One JSON line
# per run is appended to ${PARITY_METRICS_FILE:-test-results/parity-
# metrics.jsonl} on the HOST (the verify copy is deleted on exit, and a
# run killed at the limit must still leave its record), the same line is
# summarised into the GitHub step summary when one is available, and a
# usage of 80% or more raises a warning annotation. Measurement only:
# the limit, the test selection and every test are unchanged, the
# metrics step never alters the run's exit code, and no CI failure is
# derived from the usage figure.
parity_started_at=$(date +%s)
parity_rc=0
timeout --signal=TERM --kill-after=10s "${PARITY_TIMEOUT_SEC}s" docker run --rm --name "$name" \
  --network none --cap-drop ALL --security-opt no-new-privileges \
  --read-only --user "$(id -u):$(id -g)" --pids-limit 128 --cpus 2 --memory 3g \
  --tmpfs /tmp:rw,nosuid,nodev,size=512m,mode=1777 \
  --mount "type=bind,src=$verify_root,dst=/work" \
  --mount "type=bind,src=$root/node_modules,dst=/work/node_modules,readonly" \
  --workdir /work --env HOME=/tmp --env CI=true --env NODE_ENV=test \
  --env FREE_ONLY=false --env ORIGIN_ISOLATED_VERIFY=true \
  --env PATH=/work/node_modules/.bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  node:22-bookworm-slim sh -eu -c \
  "vitest run --configLoader runner --maxWorkers=2 --exclude 'tests/e2e/**' --exclude 'tests/api/**' --reporter=default --reporter=json --outputFile.json=test-results/parity-vitest.json" || parity_rc=$?
parity_ended_at=$(date +%s)
parity_duration_sec=$((parity_ended_at - parity_started_at))
parity_timed_out=false
if [ "$parity_rc" -eq 124 ] || [ "$parity_rc" -eq 137 ]; then parity_timed_out=true; fi
parity_metrics_file="${PARITY_METRICS_FILE:-$root/test-results/parity-metrics.jsonl}"
mkdir -p "$(dirname "$parity_metrics_file")"
PARITY_METRICS_FILE="$parity_metrics_file" \
PARITY_REPORT_JSON="$verify_root/test-results/parity-vitest.json" \
PARITY_DURATION_SEC="$parity_duration_sec" \
PARITY_TIMEOUT_SEC="$PARITY_TIMEOUT_SEC" \
PARITY_EXIT_CODE="$parity_rc" \
PARITY_TIMED_OUT="$parity_timed_out" \
node --input-type=module -e '
  import { appendFileSync, readFileSync } from "node:fs";
  let counts = { filesTotal: null, filesFailed: null, testsTotal: null, testsFailed: null };
  try {
    const report = JSON.parse(readFileSync(process.env.PARITY_REPORT_JSON, "utf8"));
    counts = {
      filesTotal: report.numTotalTestSuites ?? null,
      filesFailed: report.numFailedTestSuites ?? null,
      testsTotal: report.numTotalTests ?? null,
      testsFailed: report.numFailedTests ?? null,
    };
  } catch { /* a killed run may leave no report; the record still stands */ }
  const durationSec = Number(process.env.PARITY_DURATION_SEC);
  const timeoutSec = Number(process.env.PARITY_TIMEOUT_SEC);
  const record = {
    ts: new Date().toISOString(),
    runId: process.env.GITHUB_RUN_ID ?? "local",
    attempt: Number(process.env.GITHUB_RUN_ATTEMPT ?? 1),
    sha: process.env.GITHUB_SHA ?? "local",
    durationSec,
    timeoutSec,
    usagePct: timeoutSec > 0 ? Math.round((durationSec / timeoutSec) * 1000) / 10 : null,
    ...counts,
    exitCode: Number(process.env.PARITY_EXIT_CODE),
    timedOut: process.env.PARITY_TIMED_OUT === "true",
    workers: 2,
    cpus: 2,
    memory: "3g",
  };
  appendFileSync(process.env.PARITY_METRICS_FILE, `${JSON.stringify(record)}\n`);
  console.log(`[parity-metrics] duration=${record.durationSec}s timeout=${record.timeoutSec}s usage=${record.usagePct}% tests=${record.testsTotal} failed=${record.testsFailed} exit=${record.exitCode} timedOut=${record.timedOut}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `| Parity suite | ${record.durationSec}s / ${record.timeoutSec}s (${record.usagePct}%) | tests ${record.testsTotal}, failed ${record.testsFailed} | exit ${record.exitCode}${record.timedOut ? " (timed out)" : ""} |\n`);
  }
  if (record.usagePct !== null && record.usagePct >= 80) {
    console.log(`::warning::Parity suite used ${record.usagePct}% of its ${record.timeoutSec}s limit (DR-T02: shard work is due before the next exceedance).`);
  }
' || true
exit "$parity_rc"
