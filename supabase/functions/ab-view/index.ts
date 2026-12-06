/**
 * UGC Hoox — A/B view counter
 *
 * The page calls this ONCE per new visitor (the first time the <head> script
 * assigns them a CTA variant and can remember it). It stores one row in
 * `ab_views` with just the variant — no IP, no cookie, no personal data — so
 * waitlist-stats can divide signups by visitors per variant.
 *
 *   OPTIONS            → CORS preflight: 204 for ALLOWED_ORIGINS, else 403
 *   not POST           → 405
 *   origin not allowed → 403
 *   body not {variant: "A"|"B"} → 400 { error: "invalid" }
 *   over AB_VIEWS_PER_HOUR (default 2000) in the last hour → 429, not stored
 *   stored             → 200 { ok: true }
 *   database failure   → 500 { error: "server" }
 *
 * Secrets: ALLOWED_ORIGINS (same as waitlist-signup), optional AB_VIEWS_PER_HOUR.
 * Table (dashboard, RLS on, no policies): ab_views (id, created_at, variant).
 *
 * Deploy: supabase functions deploy ab-view --no-verify-jwt
 */

import { agoParam, countRows, db, ensureOk } from '../_shared/supabase.ts';
import { allowedOrigin, json, preflight, readObject } from '../_shared/http.ts';

const HOUR_MS = 60 * 60 * 1000;

function hourlyCap(): number {
  const value = Number(Deno.env.get('AB_VIEWS_PER_HOUR'));
  return Number.isInteger(value) && value > 0 ? value : 2000;
}

Deno.serve(async (req) => {
  const origin = allowedOrigin(req);

  if (req.method === 'OPTIONS') return preflight(origin);
  if (req.method !== 'POST') return json({ error: 'method' }, 405, origin);
  if (!origin) return json({ error: 'origin' }, 403, null);

  const body = await readObject(req);
  const variant = body?.variant;
  if (variant !== 'A' && variant !== 'B') return json({ error: 'invalid' }, 400, origin);

  try {
    if (await countRows('ab_views', `created_at=gte.${agoParam(HOUR_MS)}`) >= hourlyCap()) {
      return json({ error: 'rate_limited' }, 429, origin);
    }
    await ensureOk(
      await db('ab_views', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ variant }),
      }),
      'Record view',
    );
  } catch (err) {
    console.error(err);
    return json({ error: 'server' }, 500, origin);
  }

  return json({ ok: true }, 200, origin);
});
