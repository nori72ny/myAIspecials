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
timeout --signal=TERM --kill-after=10s 600s docker run --rm --name "$name" \
  --network none --cap-drop ALL --security-opt no-new-privileges \
  --read-only --user "$(id -u):$(id -g)" --pids-limit 128 --cpus 2 --memory 3g \
  --tmpfs /tmp:rw,nosuid,nodev,size=512m,mode=1777 \
  --mount "type=bind,src=$verify_root,dst=/work" \
  --mount "type=bind,src=$root/node_modules,dst=/work/node_modules,readonly" \
  --workdir /work --env HOME=/tmp --env CI=true --env NODE_ENV=test \
  --env FREE_ONLY=false --env ORIGIN_ISOLATED_VERIFY=true \
  --env PATH=/work/node_modules/.bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  node:22-bookworm-slim sh -eu -c \
  "vitest run --configLoader runner --maxWorkers=2 --exclude 'tests/e2e/**' --exclude 'tests/api/**' --reporter=default"
