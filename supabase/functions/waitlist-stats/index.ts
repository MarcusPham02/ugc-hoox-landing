/**
 * UGC Hoox — admin: A/B test results
 *
 *   curl "https://<ref>.supabase.co/functions/v1/waitlist-stats" -H "x-admin-secret: $ADMIN_SECRET"
 *
 * → 200 {
 *     tracking_since,                       first ab_views row (null = none yet)
 *     A: { visitors, signups, confirmed, conversion_pct },
 *     B: { ... },
 *     signups_before_tracking: { A, B },    signups older than tracking_since (not in the rates)
 *     signups_without_variant,
 *     test: { z, p_value, verdict }         two-proportion z-test on signups ÷ visitors
 *   }
 *   401 wrong/missing secret · 405 not GET/POST · 500 database error
 *
 * Rates only use signups made since visitor counting started, so both sides
 * of the fraction cover the same period. Server-to-server only (no CORS).
 *
 * Secrets: ADMIN_SECRET (same as waitlist-resend-pending).
 * Deploy: supabase functions deploy waitlist-stats --no-verify-jwt
 */

import { countRows, db, ensureOk } from '../_shared/supabase.ts';
import { checkAdmin, reply } from '../_shared/http.ts';

// Below these, the verdict is "not enough data yet" whatever the p-value says.
const MIN_VISITORS = 100;
const MIN_SIGNUPS = 20;

type Arm = { visitors: number; signups: number; confirmed: number; conversion_pct: number | null };

/** Standard normal CDF (Abramowitz–Stegun 7.1.26 erf approximation, |error| < 1.5e-7). */
function normalCdf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/** Two-sided two-proportion z-test: is B's rate different from A's? */
export function compare(a: Arm, b: Arm): { z: number | null; p_value: number | null; verdict: string } {
  if (a.visitors < MIN_VISITORS || b.visitors < MIN_VISITORS || a.signups + b.signups < MIN_SIGNUPS) {
    return {
      z: null,
      p_value: null,
      verdict: `not enough data yet (need ${MIN_VISITORS}+ visitors per variant and ${MIN_SIGNUPS}+ signups in total)`,
    };
  }
  const pa = a.signups / a.visitors;
  const pb = b.signups / b.visitors;
  const pooled = (a.signups + b.signups) / (a.visitors + b.visitors);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / a.visitors + 1 / b.visitors));
  if (se === 0) return { z: 0, p_value: 1, verdict: 'no difference' };

  const z = (pb - pa) / se;
  const p = 2 * (1 - normalCdf(Math.abs(z)));
  const round = (n: number) => Math.round(n * 1000) / 1000;
  const leader = pb > pa ? 'B' : 'A';
  const verdict = p < 0.05
    ? `${leader} ahead, likely real (p=${round(p)})`
    : `no clear winner yet (${leader} ahead, p=${round(p)})`;
  return { z: round(z), p_value: round(p), verdict };
}

async function firstViewAt(): Promise<string | null> {
  const res = await ensureOk(await db('ab_views?select=created_at&order=created_at.asc&limit=1'), 'First view');
  const rows: { created_at: string }[] = await res.json();
  return rows[0]?.created_at ?? null;
}

async function arm(variant: 'A' | 'B', since: string | null): Promise<Arm> {
  const period = since ? `&created_at=gte.${encodeURIComponent(since)}` : '';
  const [visitors, signups, confirmed] = await Promise.all([
    countRows('ab_views', `variant=eq.${variant}`),
    since ? countRows('waitlist', `variant=eq.${variant}${period}`) : Promise.resolve(0),
    since ? countRows('waitlist', `variant=eq.${variant}${period}&confirmation_sent_at=not.is.null`) : Promise.resolve(0),
  ]);
  return {
    visitors,
    signups,
    confirmed,
    conversion_pct: visitors ? Math.round((signups / visitors) * 10000) / 100 : null,
  };
}

async function before(variant: 'A' | 'B', since: string | null): Promise<number> {
  return countRows('waitlist', `variant=eq.${variant}${since ? `&created_at=lt.${encodeURIComponent(since)}` : ''}`);
}

Deno.serve(async (req) => {
  if (req.method !== 'GET' && req.method !== 'POST') return reply({ error: 'method' }, 405);

  const denied = checkAdmin(req);
  if (denied) return denied;

  try {
    const since = await firstViewAt();
    const [A, B, beforeA, beforeB, noVariant] = await Promise.all([
      arm('A', since),
      arm('B', since),
      before('A', since),
      before('B', since),
      countRows('waitlist', 'variant=is.null'),
    ]);
    return reply({
      tracking_since: since,
      A,
      B,
      signups_before_tracking: { A: beforeA, B: beforeB },
      signups_without_variant: noVariant,
      test: compare(A, B),
    }, 200);
  } catch (err) {
    console.error(err);
    return reply({ error: 'server' }, 500);
  }
});
