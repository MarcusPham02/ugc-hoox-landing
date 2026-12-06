/**
 * UGC Hoox — admin: re-send confirmation emails that never went out
 *
 * Sends the "You're on the list" email to every waitlist row whose
 * confirmation_sent_at is empty (oldest first, at most MAX_PER_RUN per call,
 * about 2 per second for Resend's rate limit) and stamps each one sent.
 * Run it after a Resend outage:
 *
 *   curl -X POST "https://<ref>.supabase.co/functions/v1/waitlist-resend-pending" \
 *     -H "x-admin-secret: $ADMIN_SECRET"
 *
 * → 200 { pending, sent, failed: [row ids] }   (run again if pending > sent)
 *   401 wrong/missing secret · 405 not POST · 500 database error
 *
 * Server-to-server only: no CORS headers, so browsers can't call it.
 *
 * Secrets: ADMIN_SECRET (long random string you keep), RESEND_* and
 * DB_SECRET_KEY as for waitlist-signup.
 *
 * Deploy: supabase functions deploy waitlist-resend-pending --no-verify-jwt
 */

import { db, ensureOk, env, hourStamp, markConfirmed } from '../_shared/supabase.ts';
import { createContact, sendConfirmation } from '../_shared/resend.ts';

const MAX_PER_RUN = 50;
const PAUSE_MS = 500;

type Pending = { id: number; name: string; email: string };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Compares two strings without returning early on the first differing character. */
function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

function reply(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return reply({ error: 'method' }, 405);

  let secret: string;
  try {
    secret = env('ADMIN_SECRET');
  } catch (err) {
    console.error(err);
    return reply({ error: 'not_configured' }, 500);
  }
  if (!safeEqual(req.headers.get('x-admin-secret') ?? '', secret)) return reply({ error: 'unauthorized' }, 401);

  let rows: Pending[];
  try {
    const res = await ensureOk(
      await db(`waitlist?select=id,name,email&confirmation_sent_at=is.null&order=id.asc&limit=${MAX_PER_RUN}`),
      'List pending',
    );
    rows = await res.json();
  } catch (err) {
    console.error(err);
    return reply({ error: 'server' }, 500);
  }

  let sent = 0;
  const failed: number[] = [];
  const hour = hourStamp();
  for (const [i, row] of rows.entries()) {
    if (i > 0) await sleep(PAUSE_MS);
    try {
      await createContact(row).catch((err) => console.error(err)); // contact is best-effort
      await sendConfirmation(row, `waitlist-confirm-${row.id}-${hour}`);
      await markConfirmed(row.id);
      sent++;
    } catch (err) {
      console.error(`Row ${row.id}:`, err);
      failed.push(row.id);
    }
  }

  return reply({ pending: rows.length, sent, failed }, 200);
});
