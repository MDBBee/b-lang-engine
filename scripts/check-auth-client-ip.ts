/**
 * What Better Auth resolves as the client IP, for the `x-forwarded-for` shapes a real
 * deployment produces. Run it before changing `advanced.ipAddress` in `core/auth/auth.ts`.
 *
 * Why this exists: the rule in `getIPFromHeader` is not the obvious one. With no
 * `trustedProxies` configured, Better Auth trusts a forwarded header **only when it holds a
 * single value** — a multi-hop header resolves to `null`, and the rate limiter then falls
 * back to one shared bucket per path for every caller at once (it logs a warning saying so).
 * It does *not* take the spoofable leftmost value. So the failure mode behind a proxy that
 * appends is a collapsed limiter, not a bypassed one.
 *
 *   pnpm tsx scripts/check-auth-client-ip.ts
 *
 * The CIDRs below are placeholders. Replace them with the real proxy ranges before reading
 * the "with trustedProxies" column as an answer for production.
 */
import { getIPFromHeader } from '../node_modules/.pnpm/@better-auth+core@1.7.27_@b_f14c995abe62ea34af83685e03d64c63/node_modules/@better-auth/core/dist/utils/ip.mjs';

/** Placeholder private ranges, NOT a verified proxy list. */
const PROXY_CIDRS = ['10.0.0.0/8', '172.16.0.0/12'];

const cases: [string, string][] = [
  ['single value (one proxy that replaces)', '203.0.113.7'],
  ['client spoof + real IP appended', '1.2.3.4, 203.0.113.7'],
  ['client, then two internal hops', '203.0.113.7, 172.16.3.9, 10.1.2.3'],
  ['pure spoof, no trusted hop at all', '1.2.3.4, 5.6.7.8'],
];

for (const [label, header] of cases) {
  console.log(label);
  console.log(`  x-forwarded-for:     ${header}`);
  console.log(`  no trustedProxies:   ${String(getIPFromHeader(header, {}))}`);
  console.log(
    `  with trustedProxies: ${String(getIPFromHeader(header, { trustedProxies: PROXY_CIDRS }))}`,
  );
  console.log();
}

console.log('null  => no per-client bucket: every caller shares one limit for that path.');
console.log('Note the last case: with trustedProxies but no trusted hop, the rightmost');
console.log('untrusted value wins, and that one is still chosen by the caller. The list has');
console.log('to match the proxy that actually fronts the engine for it to mean anything.');
