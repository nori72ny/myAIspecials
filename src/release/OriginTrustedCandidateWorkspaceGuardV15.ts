import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const TRUSTED_VERIFICATION_BASELINE_V15 = new Map<string, readonly string[]>([
  ['package-lock.json', [
    '6ffbdaf5d08d45f3632432fec27324d840c6dce5',
    '163c0c4bbf7bf90996be52422c244235bc576c1f',
    'fcaa45ab900560a8586725f7ce4e0ee3b2730b74',
    '92e3cb3510d45ed2c65dcc29cee446bad48fdad2',
    '3850b924340bf3e2d4e24de94db0b7b27f75ed1a',
    // Reviewed MCP SDK 1.32.1 security update; preserve exact-content checks.
    'af43541852474fb8a1a1e4fffbb745b4ab601237',
    // 2026-10-09 Handlebars 4.7.10 security patch; external release review pending, exact blob only.
    'd3533d98f80338f81975863d08935aeb867b0e9b',
    // 2026-10-21 hono & vite security update override.
    'a5ad3feed556fb8a1a84dc188c3820c3374f9b29',
    // 2026-10-25 npm audit fix: exact reviewed lockfile blob after dependency vulnerability remediation.
    'ef2ad2a40500b1b0da2dcc3f8f6fa77df10c2618',
    // 2026-10-30 patched Vite and Hono server adapter; exact dependency-only PR lockfile blob.
    'b2d110fdecfe11d88313866bc898edf14301517c',
    // 2026-10-29 @hono/node-server 2.1.5 security patch; exact lockfile blob only.
    'b42872be62c970c93dd9a8725e9bc7bd615ac915',
    // 2026-11-06 express-rate-limit 8.7.3 direct dependency for the agent v3 rate-limit
    // guard (CodeQL js/missing-rate-limiting remediation, PR #1110); owner-approved
    // baseline update after review of the exact dependency-only lockfile delta.
    '1cee086d3fa3a423295066e2bef0a8c161103ee5',
    // 2026-11-13 hono 4.13.18 / @hono/node-server 2.1.6 security patch (overrides pin
    // update for the GHSA advisories published 2026-11-12); exact dependency-only PR
    // lockfile blob after review of the two-entry lockfile delta.
    '44f1acc8660f876aed4343dad4dd5d276e7a94b3',
    // 2026-11-15 @fontsource/m-plus-rounded-1c 5.3.0 added for the app-wide
    // rounded font (owner-requested readability change); exact dependency-only
    // PR lockfile blob after review of the single-entry lockfile delta.
    '0fbdbd8785c16d51caed29470dfb459c52a50aec',
    // 2026-11-18 picomatch 4.0.4 -> 4.0.7 (newest published release) for
    // GHSA-fc5q-39xc-vjpf / CVE-2026-112366 (ReDoS via single-branch repeated
    // extglobs). The advisory covers every picomatch release through 4.0.7
    // and no patched release exists yet, so this bump is a partial
    // remediation only; exact dependency-only PR lockfile blob after review
    // of the single-entry lockfile delta.
    'a5cd7f22a53bfac98b60f05b2e0098ede9838fc7',
    // 2026-11-18 vite 6.4.5 -> 6.4.6 security patch for GHSA-p4f5-76q4-ffq7
    // (Critical 9.1 RCE via the __vite-browser-external virtual module;
    // dev server only, exposed only when the dev server is published to
    // the network with --host / server.host. Production serves the vite
    // build output via Express and is not affected); exact
    // dependency-only PR lockfile blob after review of the single-entry
    // lockfile delta.
    'da8e606138207c1543c5c46cb9e10337b196f014',
    // 2026-12-01 cross-spawn 7.0.6 -> 7.1.2 via overrides pin (^7.0.7) for
    // GHSA-ghv9-86vm-4v8m (Critical: command injection on Windows when
    // spawning batch files; vulnerable range 7.0.0 - 7.0.6). The CI
    // production dependency audit (npm audit --omit=dev) began failing on
    // this advisory on 2026-12-01; exact dependency-only PR lockfile blob
    // after review of the single-entry lockfile delta.
    'cbb03d34fb562b60b2f677ff195807e35066adfc',
    // 2026-12-02 ws 8.21.0 -> 8.23.1 (transitive via @google/genai) for
    // GHSA-37g9-w4hg-h9qr (High: memory exhaustion DoS via unbounded
    // automatic pong responses; vulnerable range 8.0.0 - 8.22.2). The CI
    // production dependency audit (npm audit --omit=dev) began failing on
    // this advisory on 2026-12-02; exact dependency-only PR lockfile blob
    // after review of the single-entry lockfile delta.
    'a6c38fe8c49f1e83f84cb4f7fc579e2a8bc0857a',
    // 2026-12-04 dompurify 3.4.17 -> 3.4.18 (direct dependency) for
    // GHSA-qm7q-q8h9-jg8q (Moderate: SAFE_FOR_TEMPLATES bypass when
    // sanitized output is reparsed; vulnerable range <3.4.18). The CI
    // production dependency audit (npm audit --omit=dev) began failing
    // on this advisory on 2026-12-04 (PR #1686); exact dependency-only
    // PR lockfile blob after review of the single-entry lockfile delta.
    'a02ba288e6db4a9f048990eea70496204d51d335',
    // 2026-12-04 dompurify 3.4.18 -> 3.5.1 (direct dependency) for
    // GHSA-hrxw-jjj6-2g2j (High: SAFE_FOR_TEMPLATES bypass via nested
    // <form> when sanitized output is reparsed; vulnerable range
    // <3.5.0). The CI production dependency audit (npm audit
    // --omit=dev) began failing on this advisory on 2026-12-04
    // (PR #1688); exact dependency-only PR lockfile blob after
    // review of the single-entry lockfile delta.
    'ca3fe231365fa1a45fa3dc159710ac096724404b',
    // 2026-12-10 protobufjs 7.6.5 -> 7.6.6 (transitive) for
    // GHSA-vr58-973w-rrxh / GHSA-85hq-9rm8-3w8q (Moderate: unbounded
    // recursion in Any.fromObject; malformed input decoded across field
    // boundaries; vulnerable range <=7.6.5). The CI production dependency
    // audit (npm audit --omit=dev --audit-level=low) began failing on
    // these advisories on 2026-12-10 (PR #1732); exact dependency-only
    // lockfile blob after review of the single-entry lockfile delta.
    '34fa36955b4228417430aafa26ae844d5650457c',
    // 2026-12-12 @mediapipe/tasks-vision 0.10.14 added for Jarvis
    // gesture mode (on-device hand landmarks, model served from
    // own origin); exact lockfile blob after review of the
    // single-entry lockfile delta.
    'dd42b87e5d57750cc9937a482c41c60d083821df',
    // 2026-12-16 semver 6.3.1 -> 6.3.2 and 7.8.5 -> 7.8.6 (transitive
    // via @babel/core and dev tooling) for GHSA-rfgr-cjwv-66j6 /
    // CVE-2026-137201 (Moderate: ReDoS in range parsing; vulnerable
    // ranges >=6.0.0 <6.3.2 and >=7.0.0 <7.8.6, advisory published
    // 2026-12-15). The CI production dependency audit (npm audit
    // --omit=dev --audit-level=low) began failing on this advisory
    // on 2026-12-16 (PR #1821); exact dependency-only lockfile blob
    // after review of the five-entry lockfile delta.
    'a2cae6cecb34a22de28ce876afd43b794f54caa9',
    // 2026-12-22 js-yaml 3.15.2 -> 3.15.3 (dev transitive via
    // @istanbuljs/load-nyc-config) for GHSA-2xrw-5p2q-h55j (High);
    // exact dependency-only lockfile blob after review of the
    // single-entry lockfile delta. CI npm audit target not yet
    // confirmed to be js-yaml.
    'b5e6e70b107317d2bb09db9b3cd5f71d059597f5',
    // 2026-12-22 parse5 8.0.1 -> 8.1.1 (dev transitive via jsdom)
    // for GHSA-wp8c-jm64-5g84 / CVE-2026-133245 (High, CVSS 8.7:
    // denial of service through incorrect low-surrogate pairing;
    // vulnerable >=7.0.0 <8.1.1), confirmed as the sole high
    // finding in CI npm audit on PR #1855; parse5 8.1.1 also moves
    // its entities dependency 8.0.0 -> 9.0.0. Exact
    // dependency-only lockfile blob after review of the
    // two-entry lockfile delta.
    'd97159ea93c327aaf39fc4cbf1ba24da90b0dd8c',
    // 2026-12-23 es-toolkit 1.48.1 -> 1.53.1 (production transitive
    // via recharts) for GHSA-mc5p-3gj7-h877 / CVE-2026-144776
    // (High, CVSS 8.1; vulnerable >=1.26.0 <1.53.1) and hono
    // 4.13.18 -> 4.13.26 (production transitive via
    // @modelcontextprotocol/sdk) for GHSA-fchq-xxfc-3c5m /
    // CVE-2026-154431 (Low, CVSS 3.7; vulnerable <4.13.26), both
    // advisories published 2026-12-23 and confirmed as the CI
    // production dependency audit failures on PR #1862. Exact
    // dependency-only lockfile blob after review of the
    // two-entry lockfile delta.
    '38ce7c9eec7f89c5fab5ea322edf2a32bf15237d',
    // 2026-12-31 ws 8.23.1 -> 8.23.4 (transitive via @google/genai) for
    // GHSA-rx28-c24h-x234 / GHSA-w7p6-25gg-jppr (both High; vulnerable
    // range 8.0.0 - 8.23.1, fixed in 8.23.2+). The CI production
    // dependency audit (npm audit --omit=dev --audit-level=low) began
    // failing on these advisories on 2026-12-31 (PR #1997); exact
    // dependency-only lockfile blob after review of the single-entry
    // lockfile delta.
    'b03798c45bd4fb8e75d01741a8277b21140aba35',
  ]],
  ['vite.config.ts', [
    'fa396109dd321106533a27070567fb77f30b6e90',
    'fe7ee794c628063f6cc39fc13d503eb5a0becf80',
    // 2026-12-14 gesture WASM self-host copy plugin.
    '0d018446d70a27646c8b9727d89affbeb7a182de',
    // 2026-12-26 UI/UX再検査 候補2: DOMPurifyをvendor-markdownから
    // vendor-libsへ移し、遅延読込化した回答Markdownを初期
    // modulepreloadから外す。exact blob only.
    '7ac64600dd0c19ee03156b450e7c65289cd548ab',
    // 2026-12-27 UI/UX優先1 起動・初期ロード: フォントCSSの
    // woffフォールバック除去・フォントサブセットのインライン禁止・
    // manualChunksをReact coreのみへ是正。exact blob only.
    'b7d814c683918ba7339cea08ee90c757ed708f60',
  ]],
  ['tsconfig.json', ['166577ad1b6c79a81519689f71b0769e7f465ff3']],
  ['scripts/design-token-lock.js', [
    'a47fc4b878f84bf3b0bf303e6bf7ea5093e27803',
    // 2027-01-02 design foundation stage 3: !important ceiling ratchet (functional ceiling 45 after 320px fix).
    '344722631a1b7613f9dea8bf673e36352215d72b',
    // 2027-01-02 emergency functional ceiling 72 after order-unify merge.
    '989d1fe927448dc61a4f80f0136f26ab68e61259',
  ]],
]);
const TRUSTED_ROOT_AUTO_CONFIGS_V15 = ['vite.config.ts'] as const;

function safeRelativePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 240) return false;
  if (value.startsWith('/') || value.endsWith('/') || value.includes('\\') || value.includes('\0')) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  const segments = value.split('/');
  return segments.every(segment => segment.length > 0 && segment !== '.' && segment !== '..');
}

function gitBlobSha(content: Buffer): string {
  const header = Buffer.from(`blob ${content.length}\0`, 'utf8');
  return createHash('sha1').update(header).update(content).digest('hex');
}

async function assertRegularSingleLinkFile(root: string, relativePath: string, code: string): Promise<string> {
  const target = path.join(root, relativePath);
  let stat;
  try { stat = await fs.lstat(target); }
  catch { throw new Error(code); }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error(code);
  return target;
}

export async function assertTrustedCandidateVerificationBaselineV15(root: string): Promise<void> {
  const resolvedRoot = await fs.realpath(root);
  for (const [relativePath, expectedShas] of TRUSTED_VERIFICATION_BASELINE_V15) {
    const target = await assertRegularSingleLinkFile(
      resolvedRoot,
      relativePath,
      'TRUSTED_CANDIDATE_VERIFICATION_BASELINE_MISMATCH',
    );
    const content = await fs.readFile(target);
    if (!expectedShas.includes(gitBlobSha(content))) {
      throw new Error('TRUSTED_CANDIDATE_VERIFICATION_BASELINE_MISMATCH');
    }
  }

  const rootEntries = await fs.readdir(resolvedRoot, { withFileTypes: true });
  const autoConfigs = rootEntries
    .filter(entry => /^(?:(?:vite|vitest)\.config\.[A-Za-z0-9]+|vitest\.workspace\.[A-Za-z0-9]+|\.env(?:\.local|\.test(?:\.local)?|\.production(?:\.local)?)?)$/.test(entry.name))
    .map(entry => entry.name)
    .sort();
  if (JSON.stringify(autoConfigs) !== JSON.stringify([...TRUSTED_ROOT_AUTO_CONFIGS_V15].sort())) {
    throw new Error('TRUSTED_CANDIDATE_VERIFICATION_CONFIG_SET_MISMATCH');
  }
}

export function assertTrustedCandidateDiffScopeV15(input: {
  actualPaths: readonly string[];
  reportedPaths: readonly string[];
  requiredPaths: readonly string[];
}): void {
  const normalize = (values: readonly string[]) => {
    if (!Array.isArray(values) || values.some(value => !safeRelativePath(value))) {
      throw new Error('TRUSTED_CANDIDATE_DIFF_SCOPE_INVALID');
    }
    return [...new Set(values)].sort();
  };
  const actual = normalize(input.actualPaths);
  const reported = normalize(input.reportedPaths);
  const required = new Set(normalize(input.requiredPaths));

  if (JSON.stringify(actual) !== JSON.stringify(reported)) {
    throw new Error('TRUSTED_CANDIDATE_DIFF_REPORT_MISMATCH');
  }
  if (actual.some(file => !required.has(file))) {
    throw new Error('TRUSTED_CANDIDATE_UNAUTHORIZED_DIFF');
  }
}

export async function assertTrustedCandidatePathNoSymlinksV15(
  root: string,
  relativePath: string,
  options: { leafMayBeMissing?: boolean } = {},
): Promise<void> {
  if (!safeRelativePath(relativePath)) throw new Error('TRUSTED_CANDIDATE_PATH_INVALID');
  const resolvedRoot = await fs.realpath(root);
  const segments = relativePath.split('/');
  let current = resolvedRoot;

  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) throw new Error('TRUSTED_CANDIDATE_SYMLINK_BLOCKED');
      if (index === segments.length - 1) {
        if (!stat.isFile()) throw new Error('TRUSTED_CANDIDATE_SPECIAL_FILE_BLOCKED');
        if (stat.nlink !== 1) throw new Error('TRUSTED_CANDIDATE_HARDLINK_BLOCKED');
      } else if (!stat.isDirectory()) {
        throw new Error('TRUSTED_CANDIDATE_PATH_INVALID');
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        if (options.leafMayBeMissing === true) return;
      }
      throw error;
    }
  }
}

export async function writeTrustedCandidateHiddenTestV15(
  root: string,
  relativePath: string,
  content: string,
): Promise<void> {
  if (!relativePath.startsWith('tests/__origin_heldout__/') || !safeRelativePath(relativePath)) {
    throw new Error('TRUSTED_CANDIDATE_HIDDEN_PATH_INVALID');
  }
  if (typeof content !== 'string' || !content.trim() || Buffer.byteLength(content, 'utf8') > 256 * 1024) {
    throw new Error('TRUSTED_CANDIDATE_HIDDEN_CONTENT_INVALID');
  }

  await assertTrustedCandidateVerificationBaselineV15(root);
  const resolvedRoot = await fs.realpath(root);
  const target = path.join(resolvedRoot, relativePath);
  const parentRelative = path.dirname(relativePath);

  let current = resolvedRoot;
  for (const segment of parentRelative.split('/')) {
    current = path.join(current, segment);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('TRUSTED_CANDIDATE_SYMLINK_BLOCKED');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await fs.mkdir(current);
    }
  }

  await assertTrustedCandidatePathNoSymlinksV15(resolvedRoot, relativePath, { leafMayBeMissing: true });
  await fs.writeFile(target, content, { flag: 'wx', mode: 0o600 });
  const finalStat = await fs.lstat(target);
  if (!finalStat.isFile() || finalStat.isSymbolicLink() || finalStat.nlink !== 1) {
    throw new Error('TRUSTED_CANDIDATE_HIDDEN_WRITE_INVALID');
  }
}
