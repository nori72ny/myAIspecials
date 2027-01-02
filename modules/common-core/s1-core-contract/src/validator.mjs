// ORIGIN/SOLA Common AI CORE contract validator (S1 shadow, unwired).
// Dependency-free: Node.js standard library only. No network.
//
// Trust boundary (2026-12-30 re-re-inspection D1-D3/D10, C-2..C-4):
// the request payload is UNTRUSTED. It may carry only an approvalId
// reference; the approval record itself, the expected operation binding
// (operationType + targetHash computed by the executor from the real
// operation), the clock, and capability snapshots must all come from
// the trusted side via `opts`:
//   opts.now                 trusted clock (system clock at wiring)
//   opts.resolveApproval(id) -> signature-verified approval record | null
//   opts.describeOperation(scope, obj, input)
//                            -> {operationType, targetHash} | null
//   opts.expectedOperationType / opts.expectedTargetHash
//                            shorthand binding for the top level
//   opts.stepApprovals       {stepId: {operationType, targetHash}}
//   opts.capability          {ORIGIN, SOLA} ledger-resolved snapshots
// Payload fields named expectedOperationType / expectedTargetHash /
// capability are rejected: a requester must not declare what its own
// approval should be checked against, nor fabricate capability scores.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
// RE4 (approval-binding mutation): every object crossing a trust
// boundary is snapshotted once (each property read exactly once, so a
// getter cannot change its answer between checks) and deep-frozen
// before use. Callers mutating their original afterwards cannot alter
// a binding, approval record, or decision already produced.
export function deepFreeze(value, seen = new WeakSet()) {
  // F-03 (ChatGPT v9): a revoked/throwing Proxy must not leak its trap
  // exception through a judgement entry point.
  try {
    if (!value || typeof value !== 'object' || seen.has(value)) return value;
    seen.add(value);
    for (const k of Object.keys(value)) deepFreeze(value[k], seen);
    return Object.freeze(value);
  } catch { return value; }
}
// F-01/H-1 (ChatGPT+Perplexity v9, integrated): one request may carry
// at most this many operations / routing steps / signed records.
// Snapshot node caps alone still allowed 100k operations to be judged
// (and, at wiring, executed); 1e6 ops measured allow in ~24s/+1GB.
// This S1 definition is the SINGLE source (S3 re-exports it; there is
// no second cap). Exceeding it is a named deny
// (TOO_MANY_OPERATIONS / TOO_MANY_STEPS), never truncation.
export const MAX_OPERATIONS = 64;
// H-1: identifier/endpoint strings are likewise bounded before they
// ride into reasons/digests. Single source, imported by S3.
export const MAX_OP_STRING_LENGTH = 2048;
export const MAX_SNAPSHOT_DEPTH = 64;
// L1 (Claude v8): depth alone did not bound work -- a sparse array of
// length 3e7 cost ~1.2s / ~1.1GB. Total node budget + per-array /
// per-object caps make oversized input a named refusal, fast.
export const MAX_SNAPSHOT_NODES = 200000;
export const MAX_SNAPSHOT_ARRAY_LENGTH = 100000;
export const MAX_SNAPSHOT_KEYS = 10000;
// D-3/D-5/D-8 (Claude v10): identifiers are bounded far below the
// generic string cap, unknown-field enumeration in reasons is capped,
// and snapshot work is budgeted by total string/key material as well
// as node count. A 139KB identifier previously rode into every
// per-step reason tag; 5000 unknown fields produced 5001 reasons.
export const MAX_IDENTIFIER_LENGTH = 256;
export const MAX_UNKNOWN_FIELD_ENUM = 64;
export const MAX_SNAPSHOT_STRING_LENGTH = 16384;
export const MAX_SNAPSHOT_TOTAL_CHARS = 1000000;
export const APPROVAL_AUDIENCES = Object.freeze(['ORIGIN', 'SOLA']);
export const isBoundedId = (v) => typeof v === 'string' && v.length > 0
  && v.length <= MAX_IDENTIFIER_LENGTH;
export const isApprovalAudience = (v) => APPROVAL_AUDIENCES.includes(v);
// E-1 (Perplexity v11): endpoint FORMAT validation, single source for
// S1/S3. Previously any non-empty string (http://169.254.169.254/…,
// userinfo URLs, 'not a url') satisfied the recipient binding, so an
// approval could be bound to a metadata/private/plaintext recipient.
// Format only: https, no userinfo, no fragment, a dotted hostname or
// a public IP literal. The destination ALLOWLIST itself remains a
// wiring requirement (WIRING §18); format validity is not trust.
// D-1 (Perplexity v14): canonical dotted-decimal only, ONE rule for
// endpoint / allowlist / DNS-answer judgement. Leading-zero octets
// are refused outright, never reinterpreted: WHATWG URL parsing reads
// 012.0.0.1 as octal 10.0.0.1 (private) and 010.0.0.1 as 8.0.0.1
// (public), inet_aton-style resolvers do the same, while a decimal
// judge saw 12.0.0.1 / 172.037.0.1 as public -- so a DNS answer of
// 012.0.0.1 passed isPublicIpAddress yet could connect to 10.0.0.1.
// 08.8.8.8 was likewise public here but unparseable as a URL host.
// Non-canonical forms (leading zeros, hex, integer, short forms)
// fail closed everywhere instead of being normalised differently
// by each layer.
export function isCanonicalIpv4(host) {
  if (typeof host !== 'string') return false;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  return m.slice(1).every((octet) => octet === '0' || !octet.startsWith('0'));
}
function isPrivateIpv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  if (!isCanonicalIpv4(host)) return true; // non-canonical: fail closed
  const o = m.slice(1).map(Number);
  if (o.some((n) => n > 255)) return true;
  const [a, b, c] = o;
  // D-4 (Perplexity v15): IANA special-purpose ranges beyond the
  // private blocks -- AS112-v4 192.31.196.0/24, AMT 192.52.193.0/24,
  // direct-delegation AS112 192.175.48.0/24 -- are not public
  // destinations either (they were judged public and allowlistable).
  if (a === 192 && ((b === 31 && c === 196) || (b === 52 && c === 193)
      || (b === 175 && c === 48))) return true;
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && (b === 0 || b === 88 || b === 168))
    || (a === 198 && (b === 18 || b === 19 || b === 51))
    || (a === 203 && b === 0);
}
// D-1 (Perplexity v12): parse IPv6 into hextets and judge by prefix,
// not by string prefix. The v11 form let translation/embedding
// prefixes through (64:ff9b::a9fe:a9fe = NAT64 to 169.254.169.254,
// 2002:a9fe:a9fe:: = 6to4 to the same, ::7f00:1 v4-compatible),
// plus discard 100::/64, IETF-special 2001::/23 and any non-global
// space (4000::1). Embedded IPv4 is re-judged with isPrivateIpv4
// for mapped/6to4; NAT64 is refused outright (D-2 v21, below). Everything else must be global unicast 2000::/3
// outside the special ranges inside it (2001::/23, 2001:db8::/32,
// 3fff::/20 documentation). Unparseable input fails closed.
function parseIpv6(host) {
  let h = host.toLowerCase();
  const zone = h.indexOf('%');
  if (zone !== -1) return null; // zone ids are link-local shorthand
  const dotted = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (dotted) {
    // D-1 v14: embedded dotted form must be canonical too
    // (::ffff:012.0.0.1 must not slip past as decimal-public).
    if (!isCanonicalIpv4(dotted[0])) return null;
    const o = dotted.slice(1).map(Number);
    if (o.some((n) => n > 255)) return null;
    const hi = ((o[0] << 8) | o[1]).toString(16);
    const lo = ((o[2] << 8) | o[3]).toString(16);
    h = `${h.slice(0, dotted.index)}${hi}:${lo}`;
  }
  const halves = h.split('::');
  if (halves.length > 2) return null;
  const part = (t) => (t === '' ? [] : t.split(':'));
  const head = part(halves[0]);
  const tail = halves.length === 2 ? part(halves[1]) : null;
  let groups;
  if (tail === null) {
    if (head.length !== 8) return null;
    groups = head;
  } else {
    if (head.length + tail.length > 7) return null;
    groups = [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
  }
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}
const embeddedV4Private = (hi, lo) => isPrivateIpv4(
  `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`) !== false;
function isPrivateIpv6(host) {
  const g = parseIpv6(host);
  if (g === null) return true;
  const [a, b, c] = g;
  const zeros = (n) => g.slice(0, n).every((x) => x === 0);
  // IPv4-embedded forms: re-judge the embedded address.
  if (zeros(5) && g[5] === 0xffff) return embeddedV4Private(g[6], g[7]); // ::ffff:0:0/96 mapped
  // D-1 (Perplexity v17): ::/96 IPv4-compatible is deprecated and
  // refused outright, embedded address notwithstanding. It was
  // re-judged by the embedded IPv4, so ::8.8.8.8 / ::808:808 were
  // judged public and allowlistable even though the prefix is not
  // global unicast and layers differ on whether/how they connect
  // to the embedded IPv4 (incl. ::, ::1, ::127.0.0.1 spellings).
  if (zeros(6)) return true; // ::/96 v4-compatible: refuse outright
  // D-2 (Perplexity v21): NAT64 refused outright, embedded address
  // notwithstanding. The well-known 64:ff9b::/96 prefix was re-judged
  // by the embedded IPv4, so 64:ff9b::808:808 was a public endpoint,
  // allowlistable, and a public DNS answer -- but the destination a
  // NAT64 address reaches is chosen by the translator (and by
  // DNS64 synthesis), not by the address as written, so the
  // allowlist host and the connected host are different parties.
  // Same class as ::/96 (v17): a translation prefix is not a global
  // unicast destination. Covers well-known /96, local-use
  // 64:ff9b:1::/48, and every other 64:ff9b::/32 spelling.
  if (a === 0x64 && b === 0xff9b) return true; // NAT64: refuse outright (D-2 v21)
  if (a === 0x2002) return embeddedV4Private(b, c); // 2002::/16 6to4
  // Global unicast only, minus special ranges inside 2000::/3.
  if ((a & 0xe000) !== 0x2000) return true; // incl. 100::/64, fc00::/7, fe80::/10, ff00::/8, 5f00::/16
  if (a === 0x2001 && b < 0x200) return true; // 2001::/23 IETF special (Teredo, benchmarking, ORCHID, ...)
  if (a === 0x2001 && b === 0xdb8) return true; // 2001:db8::/32 documentation
  if (a === 0x3fff && (b & 0xf000) === 0) return true; // 3fff::/20 documentation
  // E-2 (Perplexity v18): 3ffe::/16 is the deprecated 6bone
  // prefix, returned by RFC 3701. Inside 2000::/3 it was judged
  // global unicast, so [3ffe::1] was a public endpoint and a
  // public DNS answer; refuse the whole /16 outright.
  if (a === 0x3ffe) return true; // 3ffe::/16 6bone (deprecated)
  return false;
}
// D-2 (Perplexity v12): single source for the wiring-side DNS
// re-check. A resolved A/AAAA answer is a public destination only
// if this returns true for EVERY answer; format-valid hostnames
// alone never prove the resolved address is public (rebinding).
export function isPublicIpAddress(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  // Holdout 2027-01-01: brackets are IPv6-literal syntax only. A
  // bracketed IPv4 answer ('[8.8.8.8]') was stripped and judged
  // public, blessing a spelling no resolver returns and other
  // layers refuse; a stray bracket likewise fails closed.
  const bracketed = value.startsWith('[') || value.endsWith(']');
  if (bracketed && !(value.startsWith('[') && value.endsWith(']')
      && value.slice(1, -1).includes(':'))) return false;
  const host = value.toLowerCase().replace(/^\[|\]$/g, '');
  if (host.includes(':')) return !isPrivateIpv6(host);
  const v4 = isPrivateIpv4(host);
  return v4 === false;
}
// D-1 (Perplexity v15): a host whose every label is numeric or hex
// is an IP-literal attempt in some layer's grammar (WHATWG/inet_aton
// read 0x08080808, 134744072 and 8.8.2056 all as 8.8.8.8, and
// 0x7f000001 / 2130706433 / 127.1 as loopback). Only the canonical
// dotted-decimal form may pass; every other numeric/hex form fails
// closed instead of being silently normalised to a public host that
// the DNS-answer and allowlist layers would refuse as written.
export function isNumericHostLiteral(host) {
  if (typeof host !== 'string' || host.length === 0) return false;
  // C-1 (Perplexity v16): fullwidth / other Unicode decimal digits
  // are numeric labels too. WHATWG+IDNA maps \uFF18.\uFF18.\uFF18.\uFF18
  // to 8.8.8.8 (and circled digits to 127...), so a judge that only
  // recognises ASCII digits saw a DNS name where the URL layer saw
  // an IP literal. Ideographic/fullwidth dots are label separators
  // in that mapping as well. Recognise the attempt, then let the
  // canonical-ASCII rule below refuse every non-canonical spelling.
  const h = host.toLowerCase().replace(/[\u3002\uFF0E\uFF61]/g, '.')
    .replace(/\.$/, '');
  return h.split('.').every((label) =>
    /^(?:0x[0-9a-f]+|\uFF10[\uFF58\uFF38][0-9a-f\uFF41-\uFF46]+|[0-9\p{Nd}\p{No}]+)$/u
      .test(label));
}
// C-1 (Perplexity v16): canonical authority spelling, ONE rule for
// endpoint and allowlist hosts. A raw authority may contain only
// ASCII host characters (letters/digits/hyphen/dot, or a bracketed
// IPv6 literal with colons/dots). Anything IDNA would silently map
// or drop -- fullwidth letters/digits, ideographic dots, soft
// hyphens, zero-width characters -- is refused as written instead
// of being blessed as the ASCII host it maps to; international
// names must arrive in punycode (xn--) form. Backslash is refused
// separately in isValidEndpoint (WHATWG treats it as '/' for
// special schemes, other layers do not).
export function isCanonicalAuthorityHost(host) {
  if (typeof host !== 'string' || host.length === 0) return false;
  const h = host.replace(/^\[|\]$/g, '');
  if (h.includes(':')) return /^[0-9a-fA-F:.]+$/.test(h);
  // D-1/D-2 (Perplexity v19): DNS name shape, not just charset.
  // Labels with a leading/trailing hyphen (-foo.example.com,
  // foo-.example.com, example.com-), a label over 63 octets, and
  // an FQDN over 253 chars (presentation form without the root
  // trailing dot) cannot exist in DNS (RFC 1035), yet were judged
  // public names and allowlistable with a public DNS answer.
  // Refuse them here, in the single source both the endpoint and
  // the allowlist entry pass through. Internal hyphens and
  // punycode (xn--...) keep previous judgement; a 63-octet label
  // and a 253-char FQDN (trailing dot included or not) are the
  // largest legal forms and also keep it.
  const name = h.replace(/\.$/, '');
  if (name.length > 253) return false;
  return /^[a-zA-Z0-9.-]+$/.test(h)
    && name.split('.').every((label) => label.length >= 1
      && label.length <= 63
      && !label.startsWith('-') && !label.endsWith('-'))
    && !(isNumericHostLiteral(h) && !isCanonicalIpv4(name));
}
export function isValidEndpoint(value) {
  if (typeof value !== 'string' || value.length === 0
      || value.length > MAX_OP_STRING_LENGTH
      || /[\s\u0000-\u001f\u007f]/.test(value)) return false;
  // C-1 (Perplexity v16, major): backslash bypass. WHATWG URL
  // parsing treats '\\' as '/' for special schemes, so
  // 'https://example.com\\@127.0.0.1/' has host example.com here
  // while the raw-authority judge below read the host as
  // 127.0.0.1 (and vice versa for other layers that keep '\\'
  // literal) -- decideEndpointDestination returned allowed=true
  // for a spelling whose destination depends on which layer reads
  // it. The scheme-separator forms 'https:\\\\0x08080808\\',
  // 'https:/\\example.com:0/' and 'https:example.com' also slipped
  // past the raw-authority checks entirely (authority regex found
  // no '://'), reviving the v15 hex-literal and port-0 bypasses.
  // Canonical spelling only: exactly 'https://' (scheme case may
  // vary) and no backslash anywhere in the endpoint; a literal
  // backslash in a path must arrive percent-encoded (%5C).
  if (value.includes('\\') || !/^https:\/\//i.test(value)) return false;
  // Holdout 2027-01-01: no fragment at all, empty included. The
  // header rule said "no fragment", but 'https://example.com/#'
  // passed because URL.hash is '' for an empty fragment; an empty
  // query ('.../?') is the same non-canonical spelling. Refuse
  // both as written; a real query ('?x=1') keeps its judgement.
  if (value.includes('#') || value.endsWith('?')) return false;
  // D-1 v14+v15: judge the RAW authority, not only the URL-normalised
  // host (new URL('https://010.0.0.1/').hostname === '8.0.0.1' and
  // new URL('https://0x08080808/').hostname === '8.8.8.8', which
  // would silently bless a non-canonical literal every other layer
  // must refuse). Bracketed IPv6 with a dotted tail likewise.
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(value)?.[1] ?? '';
  // C-1 v16: no userinfo spelling at all, empty included
  // ('https://@example.com/' parsed to a bare host here while
  // other layers may keep an empty userinfo component).
  if (authority.includes('@')) return false;
  // D-3 (Perplexity v17): '?@' with no path slash. In
  // 'https://example.com?@127.0.0.1/' WHATWG reads host
  // example.com with query '@127.0.0.1/', but a layer that scans
  // for the authority as [^/]* and splits userinfo at the last
  // '@' reads the host as 127.0.0.1 -- allowed=true for a
  // spelling whose destination depends on the reader, the same
  // class as the v16 backslash bypass. Refuse '@' anywhere
  // before the first path '/' (authority and pre-path query);
  // '@' after a path slash ('/@user', '/path?x=@y') keeps its
  // previous judgement.
  const prePath = value.slice(value.indexOf('://') + 3).split('/')[0];
  if (prePath.includes('@')) return false;
  const hostPort = authority.slice(authority.lastIndexOf('@') + 1);
  const bracketed = hostPort.startsWith('[');
  const rawHost = bracketed
    ? hostPort.slice(1, hostPort.indexOf(']'))
    : hostPort.replace(/:[^:]*$/, '');
  const rawPort = bracketed
    ? (hostPort.slice(hostPort.indexOf(']') + 1).startsWith(':')
      ? hostPort.slice(hostPort.indexOf(']') + 2) : undefined)
    : (hostPort.includes(':') ? hostPort.slice(hostPort.lastIndexOf(':') + 1) : undefined);
  // D-2 (Perplexity v15): port 0 is reserved/invalid, an empty port
  // and leading-zero ports are non-canonical spellings other layers
  // may read differently; refuse all three in the raw authority
  // (URL parsing keeps :0, drops :0443 to the default, drops ':').
  if (rawPort !== undefined
      && (!/^[0-9]+$/.test(rawPort) || rawPort === '0'
        || (rawPort.length > 1 && rawPort.startsWith('0'))
        || Number(rawPort) > 65535)) return false;
  if (rawHost.includes('%')) return false; // percent-encoded host: no layer may decode it for us
  // C-1 v16: non-ASCII / IDNA-mapped raw host (fullwidth digits or
  // letters, ideographic dots, dropped zero-width/soft-hyphen
  // characters) is refused as written; see isCanonicalAuthorityHost.
  if (!isCanonicalAuthorityHost(rawHost)) return false;
  const rawDotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(rawHost)?.[1];
  if (rawDotted && !isCanonicalIpv4(rawDotted)) return false;
  if (!bracketed && isNumericHostLiteral(rawHost)
      && !isCanonicalIpv4(rawHost)) return false;
  let url;
  try { url = new URL(value); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password
      || url.hash || !url.hostname) return false;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  // D-2 (Perplexity v17): reserved / locally-resolved names beyond
  // localhost/.local/.internal. localhost.localdomain and
  // *.localdomain (hosts-file / search-domain names),
  // broadcasthost, *.home.arpa and the rest of .arpa
  // (infrastructure), .onion (alternative resolution), .alt, and
  // the undelegated intranet suffixes .lan/.home/.corp/.intranet/
  // .private were judged public DNS names and allowlistable with
  // a public DNS answer. Refuse the suffixes outright; a public
  // endpoint must use a delegated public name.
  // E-1 (Perplexity v18): the RFC 6761 reserved TLDs .test /
  // .invalid / .example join the refused suffixes. They were left
  // format-valid in v17 because they cannot resolve, but a pure
  // destination judge must not bless foo.test as public and
  // allowlistable with a supplied public DNS answer; the suite's
  // fixture host moved off the reserved TLD to
  // endpoint.example.com (WIRING section 25).
  const RESERVED_SUFFIXES = ['.localhost', '.local', '.internal',
    '.localdomain', '.broadcasthost', '.arpa', '.onion', '.alt',
    '.lan', '.home', '.corp', '.intranet', '.private',
    '.test', '.invalid', '.example'];
  if (host === 'localhost' || host === 'localdomain'
      || host === 'broadcasthost'
      || RESERVED_SUFFIXES.some((sfx) => host.endsWith(sfx))) return false;
  if (host.includes(':')) return !isPrivateIpv6(host);
  const v4 = isPrivateIpv4(host);
  if (v4 !== null) return !v4;
  // Dotted DNS name only; single labels are intranet shorthand.
  // Holdout 2027-01-01: the final label must be a possible public
  // TLD -- at least two letters, or a punycode label. 'a.b',
  // 'example.c', 'example.1a' and 'example.a1' cannot be delegated
  // public names yet were format-valid and allowlistable with a
  // public DNS answer (the v19 DNS-impossible-name class, one
  // label further right).
  const tld = host.split('.').pop();
  return host.includes('.') && !host.startsWith('.') && !host.endsWith('.')
    && !host.includes('..') && /^[a-z0-9.-]+$/.test(host)
    && (/^[a-z]{2,}$/.test(tld) || /^xn--[a-z0-9-]{2,}$/.test(tld));
}
// F-4 (Perplexity v13): allowlist + DNS re-check as a PURE decision
// (still unwired: no resolver, no socket, no pinning here). The wiring
// side supplies the trusted allowlist (exact scheme/host/port triples;
// wildcards are refused as entries, not expanded) and EVERY A/AAAA
// answer it resolved; this returns allowed only if the endpoint is
// format-valid, exactly allowlisted, and every answer is a public IP
// (mixed public/private answers deny). Hostnames without answers deny
// (unresolved is not public). IP-literal endpoints need no answers but
// any supplied answers are still all checked. Redirects/reconnects must
// re-run this per hop (WIRING §19 D-2 / §20 F-4); pinning + TLS SNI
// remain wiring obligations this function cannot discharge.
export function decideEndpointDestination(endpoint, opts = {}) {
  const reasons = [];
  if (!isValidEndpoint(endpoint)) reasons.push('ENDPOINT_INVALID');
  const allowlist = Array.isArray(opts?.allowlist) ? opts.allowlist : null;
  const answers = opts?.dnsAnswers;
  let url = null;
  try { url = new URL(endpoint); } catch { /* already ENDPOINT_INVALID */ }
  if (url && reasons.length === 0) {
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    const port = url.port === '' ? 443 : Number(url.port);
    if (!allowlist || allowlist.length === 0) reasons.push('ALLOWLIST_REQUIRED');
    else {
      const exact = allowlist.some((e) => e && typeof e === 'object'
        && e.scheme === 'https'
        && typeof e.host === 'string' && !e.host.includes('*')
        && isCanonicalAuthorityHost(e.host)
        && !(isNumericHostLiteral(e.host) && !isCanonicalIpv4(e.host))
        && (e.port === undefined
          || (Number.isInteger(e.port) && e.port >= 1 && e.port <= 65535))
        && e.host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '') === host
        && (e.port === undefined ? 443 : e.port) === port);
      if (!exact) reasons.push('ENDPOINT_NOT_ALLOWLISTED');
    }
    const isIpLiteral = host.includes(':') || /^[0-9.]+$/.test(host);
    if (answers !== undefined && !Array.isArray(answers)) reasons.push('DNS_ANSWERS_INVALID');
    else if (!isIpLiteral && (!answers || answers.length === 0)) reasons.push('DNS_ANSWERS_REQUIRED');
    else if (Array.isArray(answers)
        && answers.some((a) => !isPublicIpAddress(a))) reasons.push('DNS_ANSWER_NOT_PUBLIC');
  }
  return Object.freeze({ allowed: reasons.length === 0, reasons: Object.freeze(reasons) });
}
// Reason-safe rendering of an untrusted key/id: never echo it whole.
export const reasonKey = (k) => (typeof k === 'string' && k.length <= 128 ? k : '(long-key)');
export function snapshotFrozen(value) {
  // F-03: Proxy traps (revoked proxy, throwing ownKeys/getPrototypeOf)
  // surface as the named INPUT_NOT_SNAPSHOTABLE refusal, never as the
  // trap's own exception.
  try { return snapshotInner(value, new Map(), 0, { nodes: 0 }); } catch (e) {
    if (e && typeof e.code === 'string') throw e;
    const err = new Error('INPUT_NOT_SNAPSHOTABLE');
    err.code = 'INPUT_NOT_SNAPSHOTABLE';
    throw err;
  }
}
function snapshotInner(value, seen, depth, budget) {
  if (typeof value === 'string') {
    budget.chars = (budget.chars ?? 0) + value.length;
    if (value.length > MAX_SNAPSHOT_STRING_LENGTH
        || budget.chars > MAX_SNAPSHOT_TOTAL_CHARS) {
      const e = new Error('INPUT_TOO_LARGE');
      e.code = 'INPUT_TOO_LARGE';
      throw e;
    }
    return value;
  }
  if (!value || typeof value !== 'object') return value;
  budget.nodes += 1;
  if (budget.nodes > MAX_SNAPSHOT_NODES) {
    const e = new Error('INPUT_TOO_LARGE');
    e.code = 'INPUT_TOO_LARGE';
    throw e;
  }
  // F-8 (Claude v6): unbounded recursion turned a deeply nested
  // unknown field into a RangeError instead of a deny/blocked
  // decision. Depth beyond the limit is a named, catchable error;
  // every public entry point converts it to a refusal.
  if (depth > MAX_SNAPSHOT_DEPTH) {
    const e = new Error('INPUT_TOO_DEEP');
    e.code = 'INPUT_TOO_DEEP';
    throw e;
  }
  if (seen.has(value)) return seen.get(value);
  // Holdout 2027-01-01: hidden own properties (symbol-keyed,
  // non-enumerable, array extras) were silently dropped, so an
  // unknown field could ride past the unknown-field checks in a
  // form the snapshot no longer showed. Refuse them by name; the
  // judged snapshot must be the whole object. Array 'length' is
  // the one legitimate non-enumerable own property.
  for (const k of Reflect.ownKeys(value)) {
    const d = Object.getOwnPropertyDescriptor(value, k);
    const arrayIndex = Array.isArray(value) && typeof k === 'string'
      && /^(0|[1-9]\d*)$/.test(k) && Number(k) < value.length;
    if (typeof k === 'symbol' || !d?.enumerable) {
      if (!(Array.isArray(value) && k === 'length')) {
        const e = new Error('HIDDEN_PROPERTY');
        e.code = 'HIDDEN_PROPERTY';
        throw e;
      }
    } else if (Array.isArray(value) && !arrayIndex) {
      const e = new Error('HIDDEN_PROPERTY');
      e.code = 'HIDDEN_PROPERTY';
      throw e;
    }
  }
  if (Array.isArray(value)) {
    // D-6 (Claude v10): holes count. Nested sparse arrays previously
    // bypassed the node budget (undefined returns before counting)
    // while snapshot still iterated every hole of every inner array.
    budget.nodes += value.length;
    if (budget.nodes > MAX_SNAPSHOT_NODES) {
      const e = new Error('INPUT_TOO_LARGE');
      e.code = 'INPUT_TOO_LARGE';
      throw e;
    }
    if (value.length > MAX_SNAPSHOT_ARRAY_LENGTH) {
      const e = new Error('INPUT_TOO_LARGE');
      e.code = 'INPUT_TOO_LARGE';
      throw e;
    }
    const out = [];
    seen.set(value, out);
    for (let i = 0; i < value.length; i++) out.push(snapshotInner(value[i], seen, depth + 1, budget));
    return Object.freeze(out);
  }
  const proto = Object.getPrototypeOf(value);
  // D2/D6 (Claude v7): a non-plain object (class instance, custom
  // prototype) was returned AS-IS, so its getters stayed live and
  // could answer differently at judgement time and at consumption
  // time. Refuse it with a named, catchable error; every public
  // entry point converts snapshot failures to a refusal.
  if (proto !== Object.prototype && proto !== null) {
    const e = new Error('NON_PLAIN_OBJECT');
    e.code = 'NON_PLAIN_OBJECT';
    throw e;
  }
  if (Object.keys(value).length > MAX_SNAPSHOT_KEYS) {
    const e = new Error('INPUT_TOO_LARGE');
    e.code = 'INPUT_TOO_LARGE';
    throw e;
  }
  const out = {};
  seen.set(value, out);
  // defineProperty, not assignment (Claude v5): an own '__proto__' key
  // (e.g. from JSON.parse) must survive as an own property so unknown-
  // field checks can see and reject it; `out['__proto__'] = v` would
  // silently set the snapshot's prototype and drop the field.
  for (const k of Object.keys(value)) {
    budget.chars = (budget.chars ?? 0) + k.length;
    if (k.length > MAX_IDENTIFIER_LENGTH || budget.chars > MAX_SNAPSHOT_TOTAL_CHARS) {
      const e = new Error('INPUT_TOO_LARGE');
      e.code = 'INPUT_TOO_LARGE';
      throw e;
    }
    Object.defineProperty(out, k, { value: snapshotInner(value[k], seen, depth + 1, budget), enumerable: true });
  }
  return Object.freeze(out);
}
export const isTooDeep = (e) => e?.code === 'INPUT_TOO_DEEP';
// Any snapshot failure (too deep, non-plain, throwing getter/proxy)
// is a refusal at judgement entry points, never an exception (D6).
export const snapshotErrorCode = (e) => (isTooDeep(e) ? 'INPUT_TOO_DEEP'
  : e?.code === 'INPUT_TOO_LARGE' ? 'INPUT_TOO_LARGE' : 'INPUT_NOT_SNAPSHOTABLE');
export const CONTRACT = deepFreeze(JSON.parse(
  readFileSync(join(here, '..', 'contract', 'core-contract.json'), 'utf8'),
));
export const SCHEMA = deepFreeze(JSON.parse(
  readFileSync(join(here, '..', 'contract', 'core-contract.schema.json'), 'utf8'),
));

// Allowlists are generated from the contract schema (single source):
// any field the schema does not declare is rejected, at every level.
// This is what stops nested `steps` inside a step, typo'd keys such as
// `destinaton` / `containsSecret` / `dataclass`, and self-asserted
// flags such as `approved:true` from being silently ignored (D1/C-4).
const allowlist = (def) => new Set(Object.keys(SCHEMA.$defs[def].properties));
const FIELDS = {
  approval: allowlist('approval'),
  shareRequest: allowlist('shareRequest'),
  evidenceClaim: allowlist('evidenceClaim'),
  capabilityRecord: allowlist('capabilityRecord'),
  capabilitySnapshot: allowlist('capabilitySnapshot'),
  routingInput: allowlist('routingInput'),
  routingStep: allowlist('routingStep'),
};
export const isPlainObject = (v) => {
  try {
    return !!v && typeof v === 'object' && !Array.isArray(v)
      && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
  } catch { return false; } // F-03: revoked Proxy is not plain, never a throw
};
function unknownFields(obj, def) {
  if (!isPlainObject(obj)) return ['<not-an-object>'];
  return Object.keys(obj).filter((k) => !FIELDS[def].has(k)).sort();
}
// D-5/D-8 (Claude v10): enumerate at most MAX_UNKNOWN_FIELD_ENUM
// unknown fields, each rendered reason-safe; the excess is named
// once, never listed whole.
export function cappedUnknownErrors(obj, def, prefix = 'UNKNOWN_FIELD') {
  const unk = unknownFields(obj, def);
  const out = unk.slice(0, MAX_UNKNOWN_FIELD_ENUM)
    .map((k) => `${prefix}:${reasonKey(k)}`);
  if (unk.length > MAX_UNKNOWN_FIELD_ENUM) out.push('TOO_MANY_UNKNOWN_FIELDS');
  return out;
}

const DATA_CLASSES = Object.keys(CONTRACT.dataClasses);
export const DATA_CLASS_RANK = { L0: 0, L1: 1, L2: 2, L3: 3, L4: 4 };
const EVIDENCE_STAGES = CONTRACT.evidenceStages;
export const STRICT_OPERATION_TYPES = CONTRACT.approval.operationTypes;
export const OPERATION_TYPES = CONTRACT.operations.types;
export const DESTINATIONS = CONTRACT.operations.destinations;
const FIXED_DESTINATION = CONTRACT.operations.fixedDestinations;
const LOCAL_DATA_TYPES = new Set(CONTRACT.operations.localDataTypes);
const DAY_MS = 24 * 60 * 60 * 1000;
export const isHex64 = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

const ok = (extra = {}) => ({ ok: true, errors: [], ...extra });
const ng = (errors, extra = {}) => ({ ok: false, errors, ...extra });

// Strict ISO 8601 instant, identical in S1 and S3 (D6): calendar-valid
// date, 'T', HH:MM:SS (seconds required), optional fractional seconds
// (1-3 digits), explicit timezone (Z or +/-HH:MM, offset at most 14:00).
// Date.parse alone accepts non-ISO strings and timezone-less strings and
// rolls invalid dates over (2026-02-30 -> Mar 2); all are rejected.
const ISO_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
function validCalendar(y, mo, d) {
  const t = Date.UTC(y, mo - 1, d);
  const dt = new Date(t);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}
export function parseIsoInstant(value) {
  if (typeof value !== 'string') return NaN;
  const m = ISO_INSTANT.exec(value);
  if (!m) return NaN;
  const [, y, mo, d, h, mi, sec, , tz] = m;
  if (!validCalendar(+y, +mo, +d) || +h > 23 || +mi > 59 || +sec > 59) return NaN;
  if (tz !== 'Z') {
    const [oh, om] = tz.slice(1).split(':').map(Number);
    if (oh > 14 || om > 59 || (oh === 14 && om !== 0)) return NaN;
  }
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : NaN;
}
// Measurement timestamps may be date-only (ledger records cite a measurement
// day, parsed as UTC midnight) or a strict instant. Approval issue/expiry
// and clocks must be strict instants.
export function parseDateOrInstant(value) {
  if (typeof value !== 'string') return NaN;
  const m = ISO_DATE.exec(value);
  if (m) return validCalendar(+m[1], +m[2], +m[3]) ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN;
  return parseIsoInstant(value);
}
// opts.now is a TRUSTED clock injection (system clock at the wiring layer,
// or a pinned time in tests/shadow rehearsal). It must never be copied from
// request payload data; decideRouting enforces that for input.now (N-06).
function resolveNow(now) {
  if (now === undefined) return Date.now();
  const t = typeof now === 'number' ? now : parseIsoInstant(now);
  return Number.isFinite(t) ? t : NaN;
}
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

export function interopContainsPersonal(dataClass) {
  return CONTRACT.dataClasses[dataClass]?.interopContainsPersonal ?? 'confirmed';
}

// Trusted approval check shared by every gated path. The payload only
// names an approvalId; the record comes from opts.resolveApproval
// (signature-verified by the wiring layer) and the expected binding
// from the executor. A self-made card in the payload proves nothing.
function checkTrustedApproval(holder, binding, opts, now) {
  const errors = [];
  if (!binding || typeof binding.operationType !== 'string' || !isHex64(binding.targetHash)) {
    errors.push('EXPECTED_OPERATION_BINDING_REQUIRED');
    return errors;
  }
  if (!OPERATION_TYPES.includes(binding.operationType)) errors.push('UNKNOWN_OPERATION_TYPE');
  const approvalId = holder?.approval?.approvalId;
  if (!isBoundedId(approvalId)) {
    errors.push(typeof approvalId === 'string' && approvalId.length > MAX_IDENTIFIER_LENGTH
      ? 'IDENTIFIER_TOO_LONG:approvalId' : 'APPROVAL_ID_REQUIRED');
    return errors;
  }
  let resolveApproval;
  try { resolveApproval = opts.resolveApproval; } catch { resolveApproval = null; }
  if (typeof resolveApproval !== 'function') {
    errors.push('VERIFIED_APPROVAL_RESOLVER_REQUIRED');
    return errors;
  }
  let rawRecord = null;
  try { rawRecord = resolveApproval(approvalId); } catch { rawRecord = null; }
  if (!rawRecord || typeof rawRecord !== 'object' || Array.isArray(rawRecord)) {
    errors.push('VERIFIED_APPROVAL_NOT_FOUND');
    return errors;
  }
  // Snapshot+freeze before any field is judged; the frozen snapshot is
  // what validateApproval sees, so post-resolution mutation of the
  // resolver's object (or a shifting getter) cannot rebind the card.
  let record;
  try { record = snapshotFrozen(rawRecord); } catch (e) {
    errors.push(snapshotErrorCode(e) === 'INPUT_TOO_DEEP' ? 'APPROVAL_RECORD_TOO_DEEP' : snapshotErrorCode(e));
    return errors;
  }
  if (!Object.isFrozen(record)) errors.push('APPROVAL_RECORD_NOT_FROZEN');
  if (record.approvalId !== approvalId) errors.push('APPROVAL_ID_MISMATCH');
  // D-2 (Claude v10): the expected audience is the trusted-side
  // EXECUTING system identity (opts.audience), never a payload field
  // and not originSystem (origin = requester, audience = the side
  // allowed to execute/consume; they differ on cross-system work).
  // A card minted for the peer system must not pass here even with
  // the same signing key and a separate consume store.
  let expectedAudience;
  try { expectedAudience = opts.audience; } catch { expectedAudience = undefined; }
  errors.push(...validateApproval(record, {
    now,
    expectedOperationType: binding.operationType,
    expectedTargetHash: binding.targetHash,
    expectedAudience,
  }).errors);
  return errors;
}
function bindingFromOpts(opts, scope, obj, input) {
  // D2 (Claude v7): every binding field is read exactly once into a
  // frozen plain object. A getter that answers one operationType to
  // the premise check and another to routing cannot split the two.
  try {
    if (typeof opts.describeOperation === 'function') {
      const b = opts.describeOperation(scope, obj, input);
      if (!b || typeof b !== 'object') return null;
      const operationType = b.operationType;
      const targetHash = b.targetHash;
      return Object.freeze({
        operationType: operationType ?? b.expectedOperationType,
        targetHash: targetHash ?? b.expectedTargetHash,
      });
    }
    if (scope === 'top') {
      const operationType = opts.expectedOperationType;
      const targetHash = opts.expectedTargetHash;
      if (operationType !== undefined || targetHash !== undefined) {
        return Object.freeze({ operationType, targetHash });
      }
      return null;
    }
    const stepApprovals = opts.stepApprovals;
    if (isPlainObject(stepApprovals)) {
      const b = stepApprovals[obj?.stepId];
      if (b && typeof b === 'object') {
        const operationType = b.operationType;
        const targetHash = b.targetHash;
        return Object.freeze({
          operationType: operationType ?? b.expectedOperationType,
          targetHash: targetHash ?? b.expectedTargetHash,
        });
      }
    }
  } catch { return null; }
  return null;
}
// Effective destination (D1/D3, Claude v7): omitting `destination`
// never downgrades an operation. The executor-described type has
// exactly one fixed destination in the contract; when the requester
// omits the field, that fixed destination IS the destination for
// every share/approval/local-only check below. Previously an L2
// model-inference with destination omitted skipped modelSendConsent/
// zdrRoute/payloadHash and routed, and an L3 peer-share with
// destination omitted returned local-only.
const effectiveDestination = (obj, binding) =>
  obj?.destination ?? FIXED_DESTINATION[binding?.operationType];

// F-03: trusted opts are read exactly once into a plain object; a
// Proxy/getter opts that throws is a named refusal, not an exception.
function readTrustedOpts(rawOpts, fields) {
  try {
    const out = {};
    for (const f of fields) out[f] = rawOpts?.[f];
    return out;
  } catch { return null; }
}

export function validateShareRequest(rawReq, opts = {}) {
  return validateShareRequestInternal(rawReq, opts, true);
}
// Routing-internal variant: share conditions only. The approval card
// itself is judged by checkTrustedApproval so that a missing/expired/
// mismatched card yields approval-required (not blocked) uniformly,
// whether the destination was declared or derived from the fixed
// destination (D1/D3). Not exported: the public entry always checks
// the card for external/model-inference sends.
function validateShareRequestInternal(rawReq, rawOpts = {}, checkApprovalCard = true) {
  let opts = readTrustedOpts(rawOpts,
    ['now', 'resolveApproval', 'expectedOperationType', 'expectedTargetHash',
      'originSystem', 'audience']);
  if (!opts) return ng(['TRUSTED_OPTS_NOT_READABLE'], { interopContainsPersonal: 'confirmed' });
  if (!isPlainObject(rawReq)) return ng(['SHARE_REQUEST_REQUIRED']);
  let req;
  try { req = snapshotFrozen(rawReq); } catch (e) {
    return ng([snapshotErrorCode(e)], { interopContainsPersonal: 'confirmed' });
  }
  const errors = cappedUnknownErrors(req, 'shareRequest');
  if (req.containsSecretValue === undefined) errors.push('SECRET_FLAG_REQUIRED');
  else if (req.containsSecretValue !== false) errors.push('SECRET_VALUE_PROHIBITED');
  if (!DATA_CLASSES.includes(req.dataClass)) {
    errors.push('UNKNOWN_DATA_CLASS_FAIL_CLOSED');
    return ng(errors, { interopContainsPersonal: 'confirmed' });
  }
  const mapping = interopContainsPersonal(req.dataClass);
  if (!DESTINATIONS.includes(req.destination)) errors.push('UNKNOWN_DESTINATION');
  // L4 (credentials/secrets) is denied everywhere, local included, in
  // both S1 and S3 (D7). L3 may stay local, never be sent (H-1).
  if (req.dataClass === 'L4') errors.push('L4_SHARE_DENIED');
  // H2 (Claude v8): content and recipient are bound, not optional.
  // Every send (peer included) names its payload hash; an external
  // send also names its endpoint. Without these an allow could be
  // re-pointed at different content / a different recipient.
  if (['peer', 'external', 'model-inference'].includes(req.destination)
      && !isHex64(req.payloadHash)) errors.push('PAYLOAD_HASH_REQUIRED');
  if (req.operationHash !== undefined && !isHex64(req.operationHash)) errors.push('OPERATION_HASH_INVALID');
  if (req.payloadDigest !== undefined && !isHex64(req.payloadDigest)) errors.push('PAYLOAD_DIGEST_INVALID');
  if (isHex64(req.payloadDigest) && isHex64(req.payloadHash)
      && req.destination === 'peer' && req.payloadDigest !== req.payloadHash) {
    errors.push('PAYLOAD_DIGEST_MISMATCH');
  }
  if (req.destination === 'external') {
    if (req.endpoint === undefined || req.endpoint === null || req.endpoint === '') {
      errors.push('ENDPOINT_REQUIRED');
    } else if (!isValidEndpoint(req.endpoint)) {
      errors.push('ENDPOINT_INVALID');
    }
  } else if (req.endpoint !== undefined && !isValidEndpoint(req.endpoint)) {
    errors.push('ENDPOINT_INVALID');
  }
  if (req.dataClass === 'L3' && req.destination !== 'local') errors.push('L3_SHARE_DENIED');
  if (req.dataClass === 'L2') {
    if (req.destination === 'peer') {
      if (req.itemConsent !== true) errors.push('L2_ITEM_CONSENT_REQUIRED');
      if (req.normalized !== true) errors.push('L2_NORMALIZED_ITEM_REQUIRED');
      if (req.containsFreeText !== false) errors.push('L2_FREE_TEXT_DENIED');
    } else if (req.destination === 'model-inference') {
      // D-3 (Perplexity): L2 model inference carries the SAME item
      // consent pair as peer share, plus modelSendConsent + zdrRoute.
      // S3 already required all five conditions; S1 previously let
      // itemConsent/normalized lapse, so the two gates disagreed.
      if (req.itemConsent !== true) errors.push('L2_ITEM_CONSENT_REQUIRED');
      if (req.normalized !== true) errors.push('L2_NORMALIZED_ITEM_REQUIRED');
      if (req.modelSendConsent !== true) errors.push('L2_MODEL_SEND_CONSENT_REQUIRED');
      if (req.zdrRoute !== true) errors.push('L2_ZDR_ROUTE_REQUIRED');
      if (req.containsFreeText !== false) errors.push('L2_FREE_TEXT_DENIED');
    } else if (req.destination === 'external') {
      errors.push('L2_EXTERNAL_SEND_DENIED');
    } else if (req.destination === 'local') {
      // E-3 (Perplexity v11): L2 local consent is ONE rule. Top-level
      // routing (F-01) and the S3 gate already required the trio for
      // local L2, but a composite local STEP (and a direct local
      // share request) needed none, so the same unit routed in S1
      // and denied in S3. The trio now applies here, which covers
      // steps via checkSteps; consent is still per-unit, never
      // borrowed from the composite parent.
      if (req.itemConsent !== true) errors.push('L2_ITEM_CONSENT_REQUIRED');
      if (req.normalized !== true) errors.push('L2_NORMALIZED_ITEM_REQUIRED');
      if (req.containsFreeText !== false) errors.push('L2_FREE_TEXT_DENIED');
    }
  }
  // X-2: $0 is absolute for every destination, peer included. A peer
  // share with costUsd 5 / 'free' / omitted is unknown-or-paid, denied.
  if (req.costUsd !== 0) errors.push('COST_NONZERO_DENIED');
  // STRICT: anything leaving the pair (external send AND model inference,
  // L0/L1/L2 alike) needs a verified approval bound by the executor to
  // the exact payload hash. D-2 (Perplexity): the approval
  // operationType is the executor-described STRICT type whenever that
  // type's fixed destination is this destination (production-publish,
  // billing, merge-..., external-connection, ... are all fixed to
  // 'external'), so one card of that type passes S1 and the S3 gate,
  // which binds rec.operationType === op.type. Deriving
  // 'external-send' unconditionally made those 7 types unpassable
  // through both gates. Without a described type the destination
  // default applies (external-send / model-inference, D10); a described
  // type fixed elsewhere is a mismatch, never silently re-derived.
  // opts.expectedOperationType is trusted-side only: the payload
  // cannot set it (unknown field above).
  if (req.destination === 'external' || req.destination === 'model-inference') {
    if (req.dataClass === 'L1' && req.sanitized !== true) errors.push('L1_SANITIZED_REQUIRED');
    if (!isHex64(req.payloadHash)) errors.push('PAYLOAD_HASH_REQUIRED');
    const fallbackType = req.destination === 'external' ? 'external-send' : 'model-inference';
    let expected; let expectedTargetHash; let optNow;
    try {
      expected = opts.expectedOperationType;
      expectedTargetHash = opts.expectedTargetHash;
      optNow = opts.now;
    } catch { return ng(['TRUSTED_OPTS_NOT_READABLE'], { interopContainsPersonal: mapping }); }
    opts = { ...opts, expectedOperationType: expected, expectedTargetHash, now: optNow };
    const expectedAllowed = expected !== undefined
      && STRICT_OPERATION_TYPES.includes(expected)
      && FIXED_DESTINATION[expected] === req.destination;
    if (expected !== undefined && !expectedAllowed) {
      errors.push('OPERATION_TYPE_DESTINATION_MISMATCH');
    }
    const derivedType = expectedAllowed ? expected : fallbackType;
    if (checkApprovalCard) {
      if (!isHex64(opts.expectedTargetHash)) errors.push('EXPECTED_TARGET_HASH_REQUIRED');
      else if (isHex64(req.payloadHash) && req.payloadHash !== opts.expectedTargetHash) {
        errors.push('PAYLOAD_HASH_MISMATCH');
      }
    }
    if (checkApprovalCard) {
      errors.push(...checkTrustedApproval(
        req,
        { operationType: derivedType, targetHash: opts.expectedTargetHash },
        opts,
        resolveNow(opts.now),
      ));
    }
  }
  const uniq = [...new Set(errors)];
  return uniq.length ? ng(uniq, { interopContainsPersonal: mapping }) : ok({ interopContainsPersonal: mapping });
}

export function validateApproval(rawApproval, rawOpts = {}) {
  const opts = readTrustedOpts(rawOpts,
    ['now', 'expectedOperationType', 'expectedTargetHash', 'expectedAudience']);
  if (!opts) return ng(['TRUSTED_OPTS_NOT_READABLE']);
  if (!isPlainObject(rawApproval)) return ng(['APPROVAL_REQUIRED']);
  let approval;
  try { approval = snapshotFrozen(rawApproval); } catch (e) {
    return ng([snapshotErrorCode(e)]);
  }
  const errors = cappedUnknownErrors(approval, 'approval');
  const now = resolveNow(opts.now);
  if (!Number.isFinite(now)) errors.push('INVALID_NOW');
  if (!isBoundedId(approval.approvalId)) {
    errors.push(typeof approval.approvalId === 'string'
      && approval.approvalId.length > MAX_IDENTIFIER_LENGTH
      ? 'IDENTIFIER_TOO_LONG:approvalId' : 'APPROVAL_ID_REQUIRED');
  }
  // D-2 (Claude v10): audience is a required, signed card field and
  // the verifier must name the audience it expects (trusted side).
  if (!isApprovalAudience(approval.audience)) errors.push('AUDIENCE_REQUIRED');
  if (!isApprovalAudience(opts.expectedAudience)) errors.push('EXPECTED_AUDIENCE_REQUIRED');
  else if (isApprovalAudience(approval.audience)
      && approval.audience !== opts.expectedAudience) errors.push('AUDIENCE_MISMATCH');
  if (!STRICT_OPERATION_TYPES.includes(approval.operationType)) errors.push('UNKNOWN_OPERATION_TYPE');
  // L-2 (Perplexity v9, integrated): payloadType and nonce are
  // REQUIRED approval fields, not optional-if-present. S3 signature
  // verification already required both; S1 accepting their absence
  // let one card pass S1 and fail S3 (and vice versa be hand-built
  // without the DSSE-style type binding / replay nonce).
  if (approval.payloadType !== CONTRACT.approval.payloadType) {
    errors.push('UNKNOWN_PAYLOAD_TYPE');
  }
  if (typeof approval.nonce === 'string'
      && approval.nonce.length > MAX_IDENTIFIER_LENGTH) {
    errors.push('IDENTIFIER_TOO_LONG:nonce');
  } else if (!(typeof approval.nonce === 'string' && approval.nonce.length >= 16)) {
    errors.push('NONCE_TOO_SHORT');
  }
  if (!opts.expectedOperationType) errors.push('EXPECTED_OPERATION_TYPE_REQUIRED');
  else if (approval.operationType !== opts.expectedOperationType) errors.push('OPERATION_TYPE_MISMATCH');
  if (approval.operationCount !== 1) errors.push('ONE_CARD_ONE_OPERATION_REQUIRED');
  // targetHash is bare lowercase hex64 in S1 and S3 alike (D6);
  // a 'sha256:' prefix is no longer accepted.
  if (!isHex64(approval.targetHash)) errors.push('TARGET_HASH_REQUIRED');
  else if (!isHex64(opts.expectedTargetHash)) errors.push('EXPECTED_TARGET_HASH_REQUIRED');
  else if (approval.targetHash !== opts.expectedTargetHash) errors.push('TARGET_HASH_MISMATCH');
  if (approval.status !== 'approved') errors.push('APPROVAL_NOT_APPROVED');
  if (approval.costUsd !== 0) errors.push('COST_NONZERO_DENIED');
  const issued = parseIsoInstant(approval.issuedAt);
  const expires = parseIsoInstant(approval.expiresAt);
  if (!Number.isFinite(issued)) errors.push('INVALID_ISSUED_AT');
  if (!Number.isFinite(expires)) errors.push('INVALID_EXPIRES_AT');
  if (Number.isFinite(issued) && Number.isFinite(expires) && expires <= issued) errors.push('EXPIRY_MUST_FOLLOW_ISSUE');
  if (Number.isFinite(issued) && Number.isFinite(expires) && expires - issued > DAY_MS) errors.push('APPROVAL_TTL_TOO_LONG');
  if (Number.isFinite(issued) && Number.isFinite(now) && issued > now) errors.push('APPROVAL_NOT_YET_ISSUED');
  if (Number.isFinite(expires) && Number.isFinite(now) && expires <= now) errors.push('APPROVAL_EXPIRED');
  if (approval.consumedAt !== undefined && approval.consumedAt !== null) errors.push('APPROVAL_ALREADY_CONSUMED');
  return errors.length ? ng(errors) : ok();
}

export function validateEvidenceClaim(rawClaim, rawOpts = {}) {
  const opts = readTrustedOpts(rawOpts, ['now']);
  if (!opts) return ng(['TRUSTED_OPTS_NOT_READABLE']);
  if (!isPlainObject(rawClaim)) return ng(['EVIDENCE_CLAIM_REQUIRED']);
  let claim;
  try { claim = snapshotFrozen(rawClaim); } catch (e) { return ng([snapshotErrorCode(e)]); }
  const errors = cappedUnknownErrors(claim, 'evidenceClaim');
  if (!EVIDENCE_STAGES.includes(claim.stage)) errors.push('UNKNOWN_EVIDENCE_STAGE');
  if (typeof claim.passed !== 'boolean') errors.push('PASSED_FLAG_REQUIRED');
  if (claim.stage === 'UNVERIFIED' && claim.passed === true) errors.push('UNVERIFIED_CANNOT_PASS');
  const measuredStages = ['EXECUTED', 'PRODUCTION-VERIFIED', 'INDEPENDENTLY-PASSED'];
  if (measuredStages.includes(claim.stage)) {
    if (!(Number.isInteger(claim.denominator) && claim.denominator > 0)) errors.push('DENOMINATOR_REQUIRED');
    // A measured claim without a numerator is not a measurement; in
    // particular passed=true must name what passed.
    if (!(Number.isInteger(claim.numerator) && claim.numerator >= 0)) {
      errors.push('NUMERATOR_REQUIRED');
    }
    if (typeof claim.numerator === 'number' && typeof claim.denominator === 'number' && claim.numerator > claim.denominator) {
      errors.push('NUMERATOR_EXCEEDS_DENOMINATOR');
    }
    if (!Number.isFinite(parseDateOrInstant(claim.measuredAt))) errors.push('MEASURED_AT_REQUIRED');
  }
  if (claim.stage === 'PRODUCTION-VERIFIED' && !(typeof claim.productionRef === 'string' && claim.productionRef.length > 0 && claim.productionRef.length <= MAX_OP_STRING_LENGTH)) {
    errors.push('PRODUCTION_REF_REQUIRED');
  }
  if (claim.stage === 'INDEPENDENTLY-PASSED') {
    if (claim.independent !== true) errors.push('INDEPENDENCE_REQUIRED');
    if (!isBoundedId(claim.creatorId) || !isBoundedId(claim.evaluatorId)
        || claim.creatorId === claim.evaluatorId) {
      errors.push('EVALUATOR_MUST_DIFFER_FROM_CREATOR');
    }
  }
  const now = resolveNow(opts.now);
  if (!Number.isFinite(now)) errors.push('INVALID_NOW');
  const measured = parseDateOrInstant(claim.measuredAt);
  if (Number.isFinite(measured) && Number.isFinite(now) && measured > now) errors.push('MEASURED_AT_IN_FUTURE');
  return errors.length ? ng(errors) : ok();
}

export function validateCapabilityRecord(rawRecord, rawOpts = {}) {
  const opts = readTrustedOpts(rawOpts, ['now']);
  if (!opts) return ng(['TRUSTED_OPTS_NOT_READABLE']);
  if (!isPlainObject(rawRecord)) return ng(['CAPABILITY_RECORD_REQUIRED']);
  let record;
  try { record = snapshotFrozen(rawRecord); } catch (e) { return ng([snapshotErrorCode(e)]); }
  const errors = cappedUnknownErrors(record, 'capabilityRecord');
  if (!isBoundedId(record.capabilityId)) {
    errors.push(typeof record.capabilityId === 'string'
      && record.capabilityId.length > MAX_IDENTIFIER_LENGTH
      ? 'IDENTIFIER_TOO_LONG:capabilityId' : 'CAPABILITY_ID_REQUIRED');
  }
  if (!['ORIGIN', 'SOLA', 'shared'].includes(record.owner)) errors.push('UNKNOWN_OWNER');
  if (!EVIDENCE_STAGES.includes(record.evidenceStage)) errors.push('UNKNOWN_EVIDENCE_STAGE');
  if (!(Number.isInteger(record.denominator) && record.denominator > 0)) errors.push('DENOMINATOR_REQUIRED');
  if (!(Number.isInteger(record.numerator) && record.numerator >= 0)) {
    errors.push('NUMERATOR_REQUIRED');
  }
  if (typeof record.passed !== 'boolean') errors.push('PASSED_FLAG_REQUIRED');
  if (typeof record.independent !== 'boolean') errors.push('INDEPENDENT_FLAG_REQUIRED');
  if (record.expiresAt !== undefined
      && !Number.isFinite(parseIsoInstant(record.expiresAt))) {
    errors.push('EXPIRES_AT_MUST_BE_ISO_INSTANT');
  }
  if (typeof record.numerator === 'number' && typeof record.denominator === 'number' && record.numerator > record.denominator) {
    errors.push('NUMERATOR_EXCEEDS_DENOMINATOR');
  }
  const ranges = { score10: [0, 10], percent: [0, 100], ratio: [0, 1], count: [0, Infinity], ms: [0, Infinity] };
  const range = ranges[record.unit];
  if (!range) errors.push('UNKNOWN_UNIT');
  else if (!(typeof record.measuredValue === 'number' && Number.isFinite(record.measuredValue) && record.measuredValue >= range[0] && record.measuredValue <= range[1])) {
    errors.push('MEASURED_VALUE_OUT_OF_RANGE');
  }
  if (record.allAxesMin !== undefined && !(typeof record.allAxesMin === 'number' && Number.isFinite(record.allAxesMin) && record.allAxesMin >= 0 && record.allAxesMin <= 10)) {
    errors.push('ALL_AXES_MIN_OUT_OF_RANGE');
  }
  const measured = parseDateOrInstant(record.measuredAt);
  const now = resolveNow(opts.now);
  if (!Number.isFinite(now)) errors.push('INVALID_NOW');
  if (!Number.isFinite(measured)) errors.push('MEASURED_AT_REQUIRED');
  else if (Number.isFinite(now) && measured > now) errors.push('MEASURED_AT_IN_FUTURE');
  return errors.length ? ng(errors) : ok();
}

function leadForKind(kind) {
  if (kind === 'execution') return 'ORIGIN';
  if (kind === 'knowledge') return 'SOLA';
  return null;
}
function peerOf(lead) {
  return lead === 'ORIGIN' ? 'SOLA' : 'ORIGIN';
}
function snapshotUsable(snap, now, { requirePassed = true, expectedOwner = null } = {}) {
  // Ledger-resolved only (D3/M-1): provenance must name the ledger
  // record it came from; inline/self-declared snapshots never reach
  // here because the payload field is rejected outright.
  if (!isPlainObject(snap)) return false;
  if (unknownFields(snap, 'capabilitySnapshot').length) return false;
  if (snap.source !== 'capability-ledger') return false;
  // Owner binding: a snapshot resolved for one system must not be
  // presented as the peer's (or vice versa) to drive R5.
  if (expectedOwner !== null && snap.owner !== expectedOwner) return false;
  if (!isBoundedId(snap.recordId)) return false;
  if (snap.evidenceRef !== `capability-ledger:${snap.recordId}`) return false;
  const { minDenominator, maxAgeDays } = CONTRACT.capabilityOverride;
  if (!(typeof snap.allAxesMin === 'number' && snap.allAxesMin >= 0 && snap.allAxesMin <= 10)) return false;
  // F-5 (Claude v6): inspection count and evaluation case count are
  // different quantities. An external-score record's denominator is
  // the number of inspections (often 1); the R5 sample-size floor
  // applies to caseCount (evaluation cases) when present, falling
  // back to denominator for measured-count records. inspectionCount,
  // when present, must merely be a positive integer.
  const caseCount = snap.caseCount ?? snap.denominator;
  if (!(Number.isInteger(caseCount) && caseCount >= minDenominator)) return false;
  if (snap.inspectionCount !== undefined
      && !(Number.isInteger(snap.inspectionCount) && snap.inspectionCount > 0)) return false;
  if (!['EXECUTED', 'PRODUCTION-VERIFIED', 'INDEPENDENTLY-PASSED'].includes(snap.evidenceStage)) return false;
  // The side being overridden away from is measured BELOW threshold;
  // requiring passed=true there made R5 unfireable from ledger data
  // (validateLedger rejects passed external scores under 9.0). The
  // peer taking over must still have passed.
  if (requirePassed && snap.passed !== true) return false;
  if (!requirePassed && typeof snap.passed !== 'boolean') return false;
  const measured = parseDateOrInstant(snap.measuredAt);
  if (!Number.isFinite(measured) || !Number.isFinite(now)) return false;
  // D-04 (Perplexity v8): an explicit sourced expiry is REQUIRED for
  // R5. Absent expiry is not "fresh for 30 days by default", and a
  // far-future expiry cannot extend usability past the measured-age
  // window below. Records without a sourced expiry (most of the
  // ledger) simply never drive a capability override.
  if (!(parseIsoInstant(snap.expiresAt) > now)) return false;
  // D4 (Perplexity v7, integrated): a redacted expiry is unknown, not
  // fresh; a masked-form snapshot cannot prove it is still within
  // its window, so it never drives a capability override.
  if (snap.expiresAtRedacted === true) return false;
  const age = now - measured;
  return age >= 0 && age <= maxAgeDays * DAY_MS;
}

const BOOL_FIELDS = ['itemConsent', 'normalized', 'containsFreeText', 'modelSendConsent', 'zdrRoute', 'sanitized'];
function structuralChecks(obj, def, tag, invalid) {
  const unk = unknownFields(obj, def);
  if (unk.length > MAX_UNKNOWN_FIELD_ENUM) invalid.push(`${tag}TOO_MANY_UNKNOWN_FIELDS`);
  for (const k of unk.slice(0, MAX_UNKNOWN_FIELD_ENUM)) {
    if (k === 'expectedOperationType' || k === 'expectedTargetHash') {
      invalid.push(`${tag}EXPECTED_BINDING_IN_PAYLOAD_DENIED:${k}`);
    } else if (k === 'capability') {
      invalid.push(`${tag}INLINE_CAPABILITY_DENIED`);
    } else if (k === 'steps') {
      invalid.push(`${tag}NESTED_STEPS_DENIED`);
    } else {
      invalid.push(`${tag}UNKNOWN_FIELD:${reasonKey(k)}`);
    }
  }
  for (const f of BOOL_FIELDS) {
    if (obj[f] !== undefined && typeof obj[f] !== 'boolean') invalid.push(`${tag}${f}:MUST_BE_BOOLEAN`);
  }
  if (obj.containsSecretValue !== undefined && obj.containsSecretValue !== false) {
    invalid.push(`${tag}SECRET_VALUE_PROHIBITED`);
  }
  // M-1 (Perplexity v9, integrated): the secret flag is required on
  // EVERY routing unit -- top level and each composite step,
  // destination declared or omitted, any data class. Previously a
  // local L0/L1 step with no declared destination omitted the flag
  // and routed, while the S3 gate denied the same unit and the
  // unified premise named SECRET_FLAG_REQUIRED: three answers for
  // one unit. Omitted is unknown, not safe, everywhere. (This
  // supersedes the RE4/P6 destination-conditional form.)
  if (obj.containsSecretValue === undefined) {
    invalid.push(`${tag}SECRET_FLAG_REQUIRED`);
  }
  if (obj.destination !== undefined && !DESTINATIONS.includes(obj.destination)) {
    invalid.push(`${tag}UNKNOWN_DESTINATION`);
  }
  if (obj.payloadHash !== undefined && !isHex64(obj.payloadHash)) invalid.push(`${tag}PAYLOAD_HASH_INVALID`);
  // F-4 (Claude v9): operationHash (operationDigest) and payloadDigest
  // (content digest) are separate fields; payloadHash is legacy whose
  // meaning depended on destination and must not be the only binding.
  if (obj.operationHash !== undefined && !isHex64(obj.operationHash)) invalid.push(`${tag}OPERATION_HASH_INVALID`);
  if (obj.payloadDigest !== undefined && !isHex64(obj.payloadDigest)) invalid.push(`${tag}PAYLOAD_DIGEST_INVALID`);
  if (obj.endpoint !== undefined && !isValidEndpoint(obj.endpoint)) {
    invalid.push(`${tag}ENDPOINT_INVALID`);
  }
  if (obj.approval !== undefined && obj.approval !== null) {
    if (!isPlainObject(obj.approval)) invalid.push(`${tag}APPROVAL_NOT_OBJECT`);
    else {
      const unk = unknownFields(obj.approval, 'approval');
      if (unk.length > MAX_UNKNOWN_FIELD_ENUM) invalid.push(`${tag}TOO_MANY_UNKNOWN_FIELDS`);
      for (const k of unk.slice(0, MAX_UNKNOWN_FIELD_ENUM)) {
        invalid.push(`${tag}APPROVAL_UNKNOWN_FIELD:${reasonKey(k)}`);
      }
    }
  }
}

// X-9: every reasonCode belongs to exactly one rule; decisions are
// built from this map so a reason can never be paired with the wrong
// ruleId (previously e.g. ROUTING_DEFAULT under R4-COMPOSITE, and
// structure/share blocks all labelled R1 by default).
export const REASON_RULE = deepFreeze({
  ROUTING_INPUT_REQUIRED: 'R1-SAFETY',
  INVALID_TRUSTED_NOW: 'R1-SAFETY',
  PAYLOAD_NOW_NOT_TRUSTED: 'R1-SAFETY',
  COST_NONZERO_OR_UNKNOWN: 'R1-SAFETY',
  IRREVERSIBLE_FLAG_REQUIRED: 'R1-SAFETY',
  REQUEST_STRUCTURE_DENIED: 'R1-SAFETY',
  L4_DENIED: 'R1-SAFETY',
  UNKNOWN_DATA_CLASS_FAIL_CLOSED: 'R1-SAFETY',
  SEND_DENIED_ON_CONFIRMED: 'R1-SAFETY',
  SAFETY_CONFIRMED_LOCAL_ONLY: 'R1-SAFETY',
  SHARE_CONDITIONS_NOT_MET: 'R1-SAFETY',
  STEP_SHARE_CONDITIONS_NOT_MET: 'R1-SAFETY',
  UNKNOWN_REASON_CODE: 'R1-SAFETY',
  ORIGIN_SYSTEM_REQUIRED: 'R1-SAFETY',
  PERSONAL_DATA_ORIGIN_KEEPS_LEAD: 'R1-SAFETY',
  IRREVERSIBLE_APPROVAL_REQUIRED: 'R2-IRREVERSIBLE',
  STEP_IRREVERSIBLE_APPROVAL_REQUIRED: 'R2-IRREVERSIBLE',
  APPROVAL_CONSUMPTION_FAILED: 'R2-IRREVERSIBLE',
  ARTIFACT_EXECUTION: 'R3-ARTIFACT-KIND',
  ARTIFACT_KNOWLEDGE: 'R3-ARTIFACT-KIND',
  COMPOSITE_FINAL_ARTIFACT_COORDINATOR: 'R4-COMPOSITE',
  COMPOSITE_DEFAULT_COORDINATOR: 'R4-COMPOSITE',
  CAPABILITY_OVERRIDE: 'R5-CAPABILITY-OVERRIDE',
  ROUTING_DEFAULT: 'R6-DEFAULT',
});

export function decideRouting(rawInput, rawOpts = {}) {
  // D2/D6: trusted opts fields are read exactly once; a throwing or
  // shifting getter in opts/input is a blocked decision, not a throw.
  let opts;
  try {
    opts = {
      now: rawOpts.now,
      resolveApproval: rawOpts.resolveApproval,
      describeOperation: rawOpts.describeOperation,
      expectedOperationType: rawOpts.expectedOperationType,
      expectedTargetHash: rawOpts.expectedTargetHash,
      stepApprovals: rawOpts.stepApprovals,
      capability: rawOpts.capability,
      consumeApproval: rawOpts.consumeApproval,
      consumeApprovals: rawOpts.consumeApprovals,
      originSystem: rawOpts.originSystem,
      audience: rawOpts.audience,
    };
  } catch {
    return deepFreeze({
      stepLeads: [], approvalErrors: [], shareErrors: ['TRUSTED_OPTS_NOT_READABLE'],
      capabilityEvidenceRefs: [], status: 'blocked', lead: null, coordinator: null,
      reasonCode: 'REQUEST_STRUCTURE_DENIED', ruleId: REASON_RULE.REQUEST_STRUCTURE_DENIED,
      interopAllowed: false, requiresApproval: false,
    });
  }
  let input;
  try {
    input = isPlainObject(rawInput) ? snapshotFrozen(rawInput) : rawInput;
  } catch (e) {
    return deepFreeze({
      stepLeads: [], approvalErrors: [], shareErrors: [snapshotErrorCode(e)],
      capabilityEvidenceRefs: [], status: 'blocked', lead: null, coordinator: null,
      reasonCode: 'REQUEST_STRUCTURE_DENIED', ruleId: REASON_RULE.REQUEST_STRUCTURE_DENIED,
      interopAllowed: false, requiresApproval: false,
    });
  }
  let decision = decideRoutingInner(input, opts);
  // F-3 (Claude v9): personal data (any unit L2/L3) never moves the
  // lead/coordinator away from the originating system. Previously R3
  // (artifact kind) and the L3 local-only path ignored originSystem,
  // and a missing/invalid origin silently fell back to the kind lead.
  // Now: valid origin fixes lead+coordinator (and personal step
  // leads); missing/invalid origin blocks by name. Owner-spec note:
  // this makes origin outrank artifact kind for L2/L3; if lead is
  // ever wired to mean data transfer, re-inspect as critical.
  if (isPlainObject(input)) {
    const rank = (c) => DATA_CLASS_RANK[c] ?? 4;
    const stepClass = (s) => Math.max(rank(input.dataClass),
      s?.dataClass === undefined ? rank(input.dataClass) : rank(s.dataClass));
    const steps = Array.isArray(input.steps) ? input.steps : [];
    const personal = [2, 3].includes(rank(input.dataClass))
      || steps.some((s) => isPlainObject(s) && [2, 3].includes(stepClass(s)));
    if (personal && decision.status !== 'blocked') {
      if (!['ORIGIN', 'SOLA'].includes(opts.originSystem)) {
        decision = {
          stepLeads: [], approvalErrors: decision.approvalErrors ?? [],
          shareErrors: [...(decision.shareErrors ?? []), 'ORIGIN_SYSTEM_REQUIRED'],
          capabilityEvidenceRefs: [], status: 'blocked', lead: null,
          coordinator: null, reasonCode: 'ORIGIN_SYSTEM_REQUIRED',
          ruleId: REASON_RULE.ORIGIN_SYSTEM_REQUIRED,
          interopAllowed: false, requiresApproval: decision.requiresApproval ?? false,
        };
      } else {
        const changed = decision.lead !== opts.originSystem
          || decision.coordinator !== opts.originSystem;
        decision = {
          ...decision, lead: opts.originSystem, coordinator: opts.originSystem,
          stepLeads: (decision.stepLeads ?? []).map((sl) => {
            const s = steps.find((x) => x?.stepId === sl.stepId);
            return s && [2, 3].includes(stepClass(s))
              ? { ...sl, lead: opts.originSystem } : sl;
          }),
          ...(changed && decision.status !== 'approval-required'
            ? { reasonCode: 'PERSONAL_DATA_ORIGIN_KEEPS_LEAD',
                ruleId: REASON_RULE.PERSONAL_DATA_ORIGIN_KEEPS_LEAD } : {}),
        };
      }
    }
  }
  // X-5: judgement and consumption are coupled when the executor
  // supplies opts.consumeApproval(approvalId) -> true | {ok} (wiring:
  // consume.mjs consumeApprovalId). A routed/local-only decision that
  // relied on approvals consumes each exactly once here; a replay
  // (second judgement of the same card) then fails consumption and is
  // blocked instead of routing again. Pure judgement without the
  // callback is NOT an execution permission (see README).
  if ((decision.status === 'routed' || decision.status === 'local-only')
      && (typeof opts.consumeApproval === 'function'
        || typeof opts.consumeApprovals === 'function') && isPlainObject(input)) {
    const ids = [input.approval?.approvalId,
      ...(Array.isArray(input.steps) ? input.steps.map((st) => st?.approval?.approvalId) : [])]
      .filter((id) => typeof id === 'string' && id.length > 0);
    // F-07 (ChatGPT v9): consuming approvals one by one burned the
    // earlier cards when a later one failed (partial consumption on a
    // blocked decision). Multiple approvals therefore require ONE
    // batch callback (wiring: consume.mjs consumeApprovalIds under a
    // single lock); with only the single callback, nothing is consumed
    // and the decision blocks by name.
    const batches = ids.length > 1 && typeof opts.consumeApprovals !== 'function'
      ? null : [ids];
    for (const batch of batches ?? [null]) {
      let consumed = false;
      try {
        if (batch === null) {
          consumed = false;
        } else if (batch.length === 0) {
          consumed = true;
        } else if (typeof opts.consumeApprovals === 'function') {
          const r = opts.consumeApprovals([...batch]);
          consumed = r === true || r?.ok === true;
        } else {
          const r = opts.consumeApproval(batch[0]);
          consumed = r === true || r?.ok === true;
        }
      } catch { consumed = false; }
      if (!consumed) {
        return deepFreeze({
          stepLeads: [], approvalErrors: ['APPROVAL_ALREADY_CONSUMED'],
          shareErrors: [batch === null
            ? 'APPROVAL_BATCH_CONSUMPTION_REQUIRED' : 'APPROVAL_CONSUMPTION_FAILED'],
          capabilityEvidenceRefs: [],
          status: 'blocked', lead: null, coordinator: null,
          reasonCode: 'APPROVAL_CONSUMPTION_FAILED',
          ruleId: REASON_RULE.APPROVAL_CONSUMPTION_FAILED,
          interopAllowed: false, requiresApproval: true,
        });
      }
    }
  }
  return deepFreeze(decision);
}
function decideRoutingInner(input, opts = {}) {
  const base = { stepLeads: [], approvalErrors: [], shareErrors: [], capabilityEvidenceRefs: [] };
  // D-5 (Perplexity): an unknown reasonCode must never silently
  // become R1. It is rewritten to the explicit UNKNOWN_REASON_CODE
  // (itself in the table) with the offending code named in
  // shareErrors, so a future internal caller cannot mislabel a block.
  const blocked = (reasonCode, shareErrors = []) => {
    const ruleId = REASON_RULE[reasonCode];
    if (!ruleId) {
      return {
        ...base, status: 'blocked', lead: null, coordinator: null,
        reasonCode: 'UNKNOWN_REASON_CODE', ruleId: REASON_RULE.UNKNOWN_REASON_CODE,
        interopAllowed: false, requiresApproval: false,
        shareErrors: [...shareErrors, `UNKNOWN_REASON_CODE:${String(reasonCode)}`],
      };
    }
    return {
      ...base, status: 'blocked', lead: null, coordinator: null,
      reasonCode, ruleId, interopAllowed: false, requiresApproval: false, shareErrors,
    };
  };
  if (!isPlainObject(input)) return blocked('ROUTING_INPUT_REQUIRED');
  const now = resolveNow(opts.now);
  if (!Number.isFinite(now)) return blocked('INVALID_TRUSTED_NOW');
  if (input.now !== undefined) {
    const payloadNow = parseIsoInstant(input.now);
    if (!Number.isFinite(payloadNow) || Math.abs(payloadNow - now) > MAX_CLOCK_SKEW_MS) {
      return blocked('PAYLOAD_NOW_NOT_TRUSTED', ['PAYLOAD_NOW_SKEWED_OR_MALFORMED']);
    }
  }
  const provisionalLead =
    leadForKind(input.artifactKind) ??
    (input.artifactKind === 'composite' ? leadForKind(input.finalArtifactKind) : null) ??
    CONTRACT.routing.defaultLead;

  if (input.costUsd !== 0) return blocked('COST_NONZERO_OR_UNKNOWN');
  if (typeof input.irreversible !== 'boolean') {
    return { ...blocked('IRREVERSIBLE_FLAG_REQUIRED'), requiresApproval: true };
  }

  // Whole-request structural checks before any early return (D1/C-4/H-1).
  const invalid = [];
  structuralChecks(input, 'routingInput', '', invalid);
  if (!isBoundedId(input.requestId)) {
    invalid.push(typeof input.requestId === 'string'
      && input.requestId.length > MAX_IDENTIFIER_LENGTH
      ? 'IDENTIFIER_TOO_LONG:requestId' : 'REQUEST_ID_REQUIRED');
  }
  if (!['execution', 'knowledge', 'composite', 'unknown'].includes(input.artifactKind)) {
    invalid.push('UNKNOWN_ARTIFACT_KIND');
  }
  if (input.dataClass === undefined) invalid.push('DATA_CLASS_REQUIRED');
  if (input.taskCategory !== undefined && !isBoundedId(input.taskCategory)) {
    invalid.push(typeof input.taskCategory === 'string'
      && input.taskCategory.length > MAX_IDENTIFIER_LENGTH
      ? 'IDENTIFIER_TOO_LONG:taskCategory'
      : 'TASK_CATEGORY_MUST_BE_NON_EMPTY_STRING');
  }
  if (input.finalArtifactKind !== undefined) {
    if (input.artifactKind !== 'composite') invalid.push('FINAL_ARTIFACT_KIND_ONLY_FOR_COMPOSITE');
    else if (!['execution', 'knowledge'].includes(input.finalArtifactKind)) invalid.push('UNKNOWN_FINAL_ARTIFACT_KIND');
  }
  const rawSteps = input.steps === undefined ? [] : input.steps;
  if (!Array.isArray(rawSteps) || (rawSteps.length && input.artifactKind !== 'composite')) {
    invalid.push('STEPS_NOT_ALLOWED');
  }
  if (input.artifactKind === 'composite' && (!Array.isArray(rawSteps) || rawSteps.length === 0)) {
    invalid.push('COMPOSITE_STEPS_REQUIRED');
  }
  // F-01: step count is capped before any per-step work; snapshot
  // node caps alone still let ~100k steps through judgement.
  if (Array.isArray(rawSteps) && rawSteps.length > MAX_OPERATIONS) {
    return blocked('REQUEST_STRUCTURE_DENIED', ['TOO_MANY_STEPS']);
  }
  const list = Array.isArray(rawSteps) ? Array.from(rawSteps) : [];
  const seenStepIds = new Set();
  const approvalIds = [];
  if (input.approval?.approvalId) approvalIds.push(input.approval.approvalId);
  const effectiveClass = (s) => {
    const top = DATA_CLASS_RANK[input.dataClass] ?? 4;
    const own = s?.dataClass === undefined ? top : (DATA_CLASS_RANK[s.dataClass] ?? 4);
    // A step may raise the classification, never lower it (H-2).
    const rank = Math.max(top, own);
    return DATA_CLASSES.find((c) => DATA_CLASS_RANK[c] === rank) ?? 'L4';
  };
  for (const s of list) {
    if (!isPlainObject(s)) { invalid.push('STEP_NOT_OBJECT'); continue; }
    const sid = isBoundedId(s.stepId) ? s.stepId
      : (typeof s.stepId === 'string' && s.stepId.length > MAX_IDENTIFIER_LENGTH
        ? '(long stepId)' : '(missing stepId)');
    structuralChecks(s, 'routingStep', `${sid}:`, invalid);
    if (sid === '(long stepId)') invalid.push('IDENTIFIER_TOO_LONG:stepId');
    else if (sid === '(missing stepId)') invalid.push('STEP_ID_REQUIRED');
    else if (seenStepIds.has(sid)) invalid.push(`${sid}:DUPLICATE_STEP_ID`);
    else seenStepIds.add(sid);
    if (!leadForKind(s.artifactKind)) invalid.push(`${sid}:UNKNOWN_STEP_ARTIFACT_KIND`);
    if (typeof s.irreversible !== 'boolean') invalid.push(`${sid}:IRREVERSIBLE_FLAG_REQUIRED`);
    if (s.costUsd !== 0) invalid.push(`${sid}:COST_NONZERO_OR_UNKNOWN`);
    if (s.dataClass !== undefined && !DATA_CLASSES.includes(s.dataClass)) {
      invalid.push(`${sid}:UNKNOWN_DATA_CLASS_FAIL_CLOSED`);
    }
    if (interopContainsPersonal(input.dataClass) === 'confirmed'
        && (s.irreversible || (s.destination !== undefined && s.destination !== 'local'))) {
      invalid.push(`${sid}:STEP_ACTION_DENIED_ON_CONFIRMED`);
    }
    if (s.approval?.approvalId) approvalIds.push(s.approval.approvalId);
  }
  if (new Set(approvalIds).size !== approvalIds.length) invalid.push('APPROVAL_REUSED_ACROSS_OPERATIONS');

  // Trusted operation bindings (executor-described). A STRICT operation
  // described by the executor cannot be waved through by declaring
  // irreversible:false with no destination (C-4), and L2/L3 personal
  // data cannot ride a remote-effect operation by labelling the
  // destination 'local' (C-1).
  const topBinding = bindingFromOpts(opts, 'top', input, input);
  const stepBindings = new Map(list.filter(isPlainObject).map((s) => [s.stepId, bindingFromOpts(opts, 'step', s, input)]));
  const bindingChecks = (obj, binding, dataClass, tag) => {
    if (!binding) return;
    if (!OPERATION_TYPES.includes(binding.operationType)) {
      invalid.push(`${tag}UNKNOWN_OPERATION_TYPE`);
      return;
    }
    const fixed = FIXED_DESTINATION[binding.operationType];
    // F-9 (Claude v6): a declared destination that contradicts the
    // type's fixed destination is denied for non-STRICT types too
    // (local-read/write -> peer, peer-share -> local previously
    // routed in S1 while the S3 gate denied them).
    if (obj.destination !== undefined && fixed && obj.destination !== fixed) {
      invalid.push(`${tag}OPERATION_DESTINATION_MISMATCH`);
    }
    // F-4: a declared operationHash must equal the trusted binding
    // targetHash on every destination (peer included).
    if (obj.operationHash !== undefined && isHex64(binding.targetHash)
        && obj.operationHash !== binding.targetHash) {
      invalid.push(`${tag}OPERATION_HASH_MISMATCH`);
    }
    // F-1 (Claude v6) + D1/D3 (Claude v7): send inspection is keyed
    // on the executor-described type's fixed destination, not on
    // whether the requester remembered to declare a destination.
    // This covers non-STRICT peer-share too: omitting `destination`
    // on a peer-fixed type is a peer share, not a local operation.
    // Secret flag is required for every described top-level operation,
    // destination declared or derived (D-OMIT-SECRET closed for
    // local-fixed STRICT types too, irreversible or not).
    if (tag === '' && obj.containsSecretValue === undefined) {
      invalid.push('SECRET_FLAG_REQUIRED');
    }
    if (fixed && fixed !== 'local' && obj.destination === undefined) {
      if (dataClass === 'L1' && (fixed === 'external' || fixed === 'model-inference')
          && obj.sanitized !== true) invalid.push(`${tag}L1_SANITIZED_REQUIRED`);
      // D3 (Perplexity v7, integrated): omitting `destination` on an
      // external/model-fixed type must not skip payload binding. The
      // payload hash is required and must equal the executor-described
      // targetHash; a mismatch blocks by name (structural), it is not
      // an approval-required retry with the same mismatched payload.
      if (fixed === 'external' || fixed === 'model-inference') {
        if (!isHex64(obj.payloadHash)) invalid.push(`${tag}PAYLOAD_HASH_REQUIRED`);
        else if (isHex64(binding.targetHash) && obj.payloadHash !== binding.targetHash) {
          invalid.push(`${tag}PAYLOAD_HASH_MISMATCH`);
        }
      }
    }
    if (!STRICT_OPERATION_TYPES.includes(binding.operationType)) return;
    // D-09 (Perplexity v8): destination omission no longer needs the
    // irreversible-or-destination declaration guard; the effective
    // destination is derived from the type in both gates and STRICT
    // approval is required regardless of the irreversible flag.
    if ((dataClass === 'L2' || dataClass === 'L3')
        && !LOCAL_DATA_TYPES.has(binding.operationType)
        && !(binding.operationType === 'model-inference' && dataClass === 'L2')) {
      invalid.push(`${tag}PERSONAL_DATA_ON_REMOTE_EFFECT_DENIED`);
    }
  };
  bindingChecks(input, topBinding, input.dataClass, '');
  for (const s of list) {
    if (isPlainObject(s)) bindingChecks(s, stepBindings.get(s.stepId), effectiveClass(s), `${s.stepId}:`);
  }
  // X-1 (supersedes RE4/P2 premise): a trusted operation description
  // is REQUIRED for every routing unit, unconditionally. Without it
  // S1 cannot know whether a STRICT operation (e.g. data-delete with
  // irreversible:false + destination:'local') is intended, so absence
  // — no describeOperation, null/throwing descriptor, or shorthand
  // binding without a known operationType — is blocked, never routed.
  // Composite top level is a coordinator, not an operation, unless it
  // itself declares a destination / irreversibility / approval.
  const described = (b) => !!b && OPERATION_TYPES.includes(b.operationType);
  if (!list.length) {
    if (!described(topBinding)) invalid.push('OPERATION_DESCRIPTION_REQUIRED');
  } else {
    if ((input.destination !== undefined || input.irreversible === true
        || input.approval?.approvalId) && !described(topBinding)) {
      invalid.push('OPERATION_DESCRIPTION_REQUIRED');
    }
    for (const s of list) {
      if (isPlainObject(s) && !described(stepBindings.get(s.stepId))) {
        invalid.push(`${s.stepId}:OPERATION_DESCRIPTION_REQUIRED`);
      }
    }
  }
  const isStrict = (b) => !!b && STRICT_OPERATION_TYPES.includes(b.operationType);
  // Claude v5: an approvalId attached to a unit that needs no approval
  // (reversible, non-STRICT, not an external/model send) is never
  // validated, yet decideRouting's consumption coupling would burn it.
  // Reject it as not applicable instead of silently consuming a card
  // nobody checked (approval-burning by attaching a victim's id).
  const unusedApproval = (u, b) => !!u?.approval?.approvalId
    && !(u.irreversible === true || isStrict(b)
      || effectiveDestination(u, b) === 'external'
      || effectiveDestination(u, b) === 'model-inference');
  if (unusedApproval(input, topBinding)) invalid.push('APPROVAL_NOT_APPLICABLE');
  for (const s of list) {
    if (isPlainObject(s) && unusedApproval(s, stepBindings.get(s.stepId))) {
      invalid.push(`${s.stepId}:APPROVAL_NOT_APPLICABLE`);
    }
  }
  if (invalid.length) return blocked('REQUEST_STRUCTURE_DENIED', [...new Set(invalid)]);

  const interop = [input.dataClass, ...list.map((s) => effectiveClass(s))]
    .every((c) => interopContainsPersonal(c) === 'none');

  // D-1 (Perplexity, major): composite step checks are one shared
  // routine and run on EVERY path that can return routed/local-only,
  // including the L3 local-only path. Previously the L3 branch
  // returned before the step loop, so a composite whose top level was
  // L3 waved through an L4 step (and a STRICT step with no approval).
  // In localOnly context a step with no declared destination is local
  // (the whole request stays local), not a peer share; a step
  // declaring a non-local destination is denied outright.
  const checkSteps = ({ localOnly = false } = {}) => {
    for (const step of list) {
      const stepClass = effectiveClass(step);
      const binding = stepBindings.get(step.stepId);
      if (stepClass === 'L4') {
        return blocked('STEP_SHARE_CONDITIONS_NOT_MET', [`${step.stepId}:L4_DENIED`]);
      }
      const stepDest = effectiveDestination(step, binding);
      if (localOnly && stepDest !== undefined && stepDest !== 'local') {
        return blocked('STEP_SHARE_CONDITIONS_NOT_MET',
          [`${step.stepId}:SEND_DENIED_ON_CONFIRMED`]);
      }
      if (step.destination !== undefined || stepClass === 'L2' || stepClass === 'L3'
          || (stepDest !== undefined && stepDest !== 'local')) {
        // M-1 (Perplexity v6): consent is per step/item, never borrowed
        // from the composite parent. Previously a step whose effective
        // class merely equalled the parent's (top L2 + step L2, step
        // class omitted, or step declaring a lower class) inherited the
        // parent's itemConsent/normalized/containsFreeText and routed,
        // while the S3 gate denied the same step for missing consent —
        // the two gates disagreed. The secret flag is likewise the
        // step's own (it was borrowable when destination was omitted).
        // Only the classification itself is inherited (effectiveClass
        // never lowers it); every consent/safety flag must be declared
        // on the step, exactly as the S3 premise binding requires.
        const v = validateShareRequestInternal({
          dataClass: stepClass,
          // D1 (Perplexity v7, integrated with Claude effective
          // destination): an omitted step destination means the
          // executor-described type's fixed destination, else local
          // -- the same meaning the S3 premise binding uses. The old
          // 'peer' default made S1 demand peer consent for a local
          // L2 step the S3 gate allowed; deriving from the binding
          // also keeps a model/external step from being downgraded
          // to local by omission (Claude D1/D3).
          destination: step.destination ?? stepDest ?? 'local',
          itemConsent: step.itemConsent,
          normalized: step.normalized,
          containsFreeText: step.containsFreeText,
          containsSecretValue: step.containsSecretValue,
          modelSendConsent: step.modelSendConsent, zdrRoute: step.zdrRoute,
          sanitized: step.sanitized, costUsd: step.costUsd,
          payloadHash: step.payloadHash, endpoint: step.endpoint, approval: step.approval,
        }, {
          now,
          resolveApproval: opts.resolveApproval,
          expectedTargetHash: binding?.targetHash,
          expectedOperationType: binding?.operationType,
          originSystem: opts.originSystem, audience: opts.audience,
        }, false);
        if (!v.ok) {
          return blocked('STEP_SHARE_CONDITIONS_NOT_MET', v.errors.map((e) => `${step.stepId}:${e}`));
        }
      }
      const stepSendBound = stepDest === 'external' || stepDest === 'model-inference';
      if (step.irreversible === true || isStrict(binding) || stepSendBound) {
        const errs = checkTrustedApproval(step, binding, opts, now);
        if (stepSendBound && isHex64(step.payloadHash)
            && isHex64(binding?.targetHash) && step.payloadHash !== binding.targetHash) {
          errs.push('PAYLOAD_HASH_MISMATCH');
        }
        if (errs.length) {
          return { ...base, status: 'approval-required', lead: provisionalLead, coordinator: provisionalLead, reasonCode: 'STEP_IRREVERSIBLE_APPROVAL_REQUIRED', ruleId: 'R2-IRREVERSIBLE', interopAllowed: false, requiresApproval: true, approvalErrors: errs.map((e) => `${step.stepId}:${e}`) };
        }
      }
    }
    return null;
  };

  // L4 / unknown classification: blocked everywhere (D7). L3: local-only
  // only when nothing is sent anywhere (H-1/D7) AND every composite
  // step passes the same checks as on the routed path (D-1).
  if (input.dataClass === 'L4' || !DATA_CLASSES.includes(input.dataClass)) {
    return blocked(input.dataClass === 'L4' ? 'L4_DENIED' : 'UNKNOWN_DATA_CLASS_FAIL_CLOSED',
      [input.dataClass === 'L4' ? 'L4_DENIED' : 'UNKNOWN_DATA_CLASS_FAIL_CLOSED']);
  }
  if (input.dataClass === 'L3') {
    // D3: an L3 peer-share/model/external operation with destination
    // omitted is a send, never local-only.
    const topDest = effectiveDestination(input, topBinding);
    if (topDest !== undefined && topDest !== 'local') {
      return blocked('SEND_DENIED_ON_CONFIRMED', ['SEND_DENIED_ON_CONFIRMED']);
    }
    const stepDecision = checkSteps({ localOnly: true });
    if (stepDecision) return stepDecision;
    if (input.irreversible || isStrict(topBinding)) {
      const errs = checkTrustedApproval(input, topBinding, opts, now);
      if (errs.length) {
        return { ...base, status: 'approval-required', lead: provisionalLead, coordinator: provisionalLead, reasonCode: 'IRREVERSIBLE_APPROVAL_REQUIRED', ruleId: 'R2-IRREVERSIBLE', interopAllowed: false, requiresApproval: true, approvalErrors: errs };
      }
    }
    return {
      ...base, status: 'local-only', lead: provisionalLead, coordinator: provisionalLead,
      stepLeads: list.map((s) => ({ stepId: s.stepId, lead: leadForKind(s.artifactKind) })),
      reasonCode: 'SAFETY_CONFIRMED_LOCAL_ONLY', ruleId: 'R1-SAFETY', interopAllowed: false,
      requiresApproval: input.irreversible === true || isStrict(topBinding)
        || list.some((s) => s.irreversible === true || isStrict(stepBindings.get(s.stepId))),
    };
  }

  // Share conditions for the top level.
  {
    const shareErrors = [];
    const topDest = effectiveDestination(input, topBinding);
    // F-01/E-3: L2 local requires the item-consent trio at the top
    // level, on composite steps (via share inspection) and in S3 --
    // one rule, per unit, never borrowed from the parent.
    if (input.dataClass === 'L2' && (topDest === undefined || topDest === 'local')) {
      if (input.itemConsent !== true) shareErrors.push('L2_ITEM_CONSENT_REQUIRED');
      if (input.normalized !== true) shareErrors.push('L2_NORMALIZED_ITEM_REQUIRED');
      if (input.containsFreeText !== false) shareErrors.push('L2_FREE_TEXT_DENIED');
    }
    if (input.destination !== undefined || (topDest !== undefined && topDest !== 'local')) {
      // D1: destination omitted on a non-local fixed type runs the
      // FULL share inspection for that destination (L2 model
      // inference: item consent + modelSendConsent + zdrRoute +
      // payloadHash + bound approval), exactly as if declared.
      const v = validateShareRequestInternal({
        dataClass: input.dataClass, destination: topDest,
        itemConsent: input.itemConsent, normalized: input.normalized,
        containsFreeText: input.containsFreeText, containsSecretValue: input.containsSecretValue,
        modelSendConsent: input.modelSendConsent, zdrRoute: input.zdrRoute,
        sanitized: input.sanitized, costUsd: input.costUsd,
        payloadHash: input.payloadHash, endpoint: input.endpoint, approval: input.approval,
      }, {
        now,
        resolveApproval: opts.resolveApproval,
        expectedTargetHash: topBinding?.targetHash,
        expectedOperationType: topBinding?.operationType,
        originSystem: opts.originSystem, audience: opts.audience,
      }, false);
      if (!v.ok) shareErrors.push(...v.errors);
    }
    if (shareErrors.length) return blocked('SHARE_CONDITIONS_NOT_MET', [...new Set(shareErrors)]);
  }

  // Composite steps are checked before the top-level approval return
  // too (D-1): an approval-required top level must not mask an L4 /
  // share-denied step, and no path returns routed with unchecked steps.
  if (input.artifactKind === 'composite') {
    const stepDecision = checkSteps();
    if (stepDecision) return stepDecision;
  }

  // Irreversible top level not already approval-bound by a send.
  const topDest2 = effectiveDestination(input, topBinding);
  const sendBound = topDest2 === 'external' || topDest2 === 'model-inference';
  // RE4/P1: a STRICT operation needs a bound approval whatever the
  // declared irreversible flag / fixed destination say (local and peer
  // STRICT types previously routed with no approval at all).
  if (input.irreversible === true || isStrict(topBinding) || sendBound) {
    const errs = checkTrustedApproval(input, topBinding, opts, now);
    if (sendBound && isHex64(input.payloadHash)
        && isHex64(topBinding?.targetHash) && input.payloadHash !== topBinding.targetHash) {
      errs.push('PAYLOAD_HASH_MISMATCH');
    }
    if (errs.length) {
      return { ...base, status: 'approval-required', lead: provisionalLead, coordinator: provisionalLead, reasonCode: 'IRREVERSIBLE_APPROVAL_REQUIRED', ruleId: 'R2-IRREVERSIBLE', interopAllowed: false, requiresApproval: true, approvalErrors: errs };
    }
  }

  if (input.artifactKind === 'composite') {
    // M1 (Claude v8): a composite carrying personal data (any unit
    // L2/L3) keeps coordination on the originating system when the
    // trusted side names it (opts.originSystem); interopAllowed is
    // already false there. Without a named origin the final-kind
    // coordinator stands -- wiring must supply originSystem, see
    // WIRING_REQUIREMENTS (residual, not silently safe).
    const personal = [input.dataClass, ...list.map((s) => effectiveClass(s))]
      .some((c) => c === 'L2' || c === 'L3');
    const coordinator = personal && ['ORIGIN', 'SOLA'].includes(opts.originSystem)
      ? opts.originSystem
      : leadForKind(input.finalArtifactKind) ?? CONTRACT.routing.defaultLead;
    return {
      ...base, status: 'routed', lead: coordinator, coordinator,
      stepLeads: list.map((s) => ({ stepId: s.stepId, lead: leadForKind(s.artifactKind) })),
      reasonCode: leadForKind(input.finalArtifactKind) ? 'COMPOSITE_FINAL_ARTIFACT_COORDINATOR' : 'COMPOSITE_DEFAULT_COORDINATOR',
      ruleId: 'R4-COMPOSITE', interopAllowed: interop,
      requiresApproval: input.irreversible === true || isStrict(topBinding)
        || list.some((s) => s.irreversible === true || isStrict(stepBindings.get(s.stepId))),
    };
  }

  const kindLead = leadForKind(input.artifactKind);
  if (kindLead) {
    const peer = peerOf(kindLead);
    // R5: snapshots only from the trusted side (ledger-resolved).
    let mine; let theirs;
    try {
      const capability = isPlainObject(opts.capability) ? opts.capability : {};
      mine = capability[kindLead];
      theirs = capability[peer];
    } catch { mine = undefined; theirs = undefined; } // F-03
    const threshold = CONTRACT.capabilityOverride.passThresholdAllAxesMin;
    const sameTask = (x) => typeof input.taskCategory === 'string' && x?.taskCategory === input.taskCategory;
    if (
      // M1 (Claude v8): capability override moves the lead to the peer;
      // on personal data (interop not allowed) the lead must not move.
      interop
      && sameTask(mine) && sameTask(theirs)
      && snapshotUsable(mine, now, { requirePassed: false, expectedOwner: kindLead })
      && snapshotUsable(theirs, now, { expectedOwner: peer })
      && mine.allAxesMin < threshold && theirs.allAxesMin >= threshold
    ) {
      return {
        ...base, status: 'routed', lead: peer, coordinator: peer,
        reasonCode: 'CAPABILITY_OVERRIDE', ruleId: 'R5-CAPABILITY-OVERRIDE',
        interopAllowed: interop,
        requiresApproval: input.irreversible === true || isStrict(topBinding),
        capabilityEvidenceRefs: [mine.evidenceRef, theirs.evidenceRef],
      };
    }
    return {
      ...base, status: 'routed', lead: kindLead, coordinator: kindLead,
      reasonCode: input.artifactKind === 'execution' ? 'ARTIFACT_EXECUTION' : 'ARTIFACT_KNOWLEDGE',
      ruleId: 'R3-ARTIFACT-KIND', interopAllowed: interop,
      requiresApproval: input.irreversible === true || isStrict(topBinding),
    };
  }

  const lead = CONTRACT.routing.defaultLead;
  return { ...base, status: 'routed', lead, coordinator: lead, reasonCode: 'ROUTING_DEFAULT', ruleId: 'R6-DEFAULT', interopAllowed: interop, requiresApproval: input.irreversible === true || isStrict(topBinding) };
}

const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));

export function validateRoutingDecision(rawDecision, input, opts = {}) {
  if (!isPlainObject(rawDecision)) return ng(['ROUTING_DECISION_REQUIRED']);
  let decision;
  try { decision = snapshotFrozen(rawDecision); } catch (e) { return ng([snapshotErrorCode(e)]); }
  const errors = [];
  if (typeof decision.reasonCode !== 'string' || decision.reasonCode.length === 0) errors.push('REASON_CODE_REQUIRED');
  if (typeof decision.ruleId !== 'string' || decision.ruleId.length === 0) errors.push('RULE_ID_REQUIRED');
  // D-5: name an unknown reason code as such; pairing it with
  // R1-SAFETY does not make it a known safety block.
  if (typeof decision.reasonCode === 'string' && decision.reasonCode.length > 0
      && !Object.hasOwn(REASON_RULE, decision.reasonCode)) {
    errors.push('UNKNOWN_REASON_CODE');
  }
  if (REASON_RULE[decision.reasonCode] !== decision.ruleId) errors.push('REASON_RULE_MISMATCH');
  // Validating a decision must never consume an approval (X-5).
  let judgeOpts;
  try {
    const { consumeApproval, consumeApprovals, ...rest } = opts;
    judgeOpts = rest;
  } catch { return ng(['TRUSTED_OPTS_NOT_READABLE']); }
  const expected = decideRouting(input, judgeOpts);
  let inputKind;
  try { inputKind = isPlainObject(input) ? snapshotFrozen(input).artifactKind : undefined; }
  catch { inputKind = undefined; }
  const defaultLead = leadForKind(inputKind) ?? CONTRACT.routing.defaultLead;
  if (decision.lead && decision.lead !== defaultLead && decision.reasonCode !== 'CAPABILITY_OVERRIDE' && decision.reasonCode !== 'PERSONAL_DATA_ORIGIN_KEEPS_LEAD' && decision.status === 'routed' && inputKind !== 'composite') {
    errors.push('LEAD_CHANGE_WITHOUT_REASON');
  }
  if (decision.reasonCode === 'CAPABILITY_OVERRIDE') {
    const refs = decision.capabilityEvidenceRefs;
    if (!Array.isArray(refs) || refs.length === 0) errors.push('CAPABILITY_EVIDENCE_REF_REQUIRED');
  }
  try {
    if (canon(decision) !== canon(expected)) errors.push('DECISION_DOES_NOT_MATCH_ROUTING_TABLE');
  } catch { errors.push('INPUT_TOO_DEEP'); }
  return errors.length ? ng(errors, { expected }) : ok({ expected });
}
