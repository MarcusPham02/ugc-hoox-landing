/**
 * UGC Hoox — waitlist signup (the only backend for the #contact form)
 *
 * The browser POSTs the form here; nothing in the page talks to the database
 * directly. Cases, in order:
 *
 *   OPTIONS            → CORS preflight: 204 for ALLOWED_ORIGINS, else 403
 *   not POST           → 405
 *   origin not allowed → 403
 *   bad JSON           → 400 { error: "invalid_json" }
 *   honeypot filled    → 200 { ok: true }   (looks successful, stores nothing)
 *   invalid field      → 400 { error: "invalid", field }
 *   over a rate limit  → 429 { error: "rate_limited" }   (per IP and per hour)
 *   already confirmed  → 409 { error: "duplicate" }
 *   on the list but never emailed → re-send the email → 200 { ok: true }
 *   new                → save → 200 { ok: true }, then Resend contact + email
 *   database failure   → 500 { error: "server" }
 *
 * Email problems are only logged: a saved signup always answers 200.
 * `confirmation_sent_at` is stamped once the email is accepted by Resend, so
 * unsent rows can be re-sent (on re-signup, or by waitlist-resend-pending).
 *
 * Keys: the page holds NO key. Every key lives in Supabase function secrets.
 * Tables have RLS ON and NO policies; only the Edge Functions touch them.
 *
 * Secrets (supabase secrets set ...):
 *   ALLOWED_ORIGINS      comma list of site origins, e.g. "http://localhost:8000"
 *   RATE_LIMIT_SALT      random string; IPs are stored only as SHA-256(salt:ip)
 *   RATE_LIMIT_PER_IP    optional, default 3 signups per IP per hour
 *   RATE_LIMIT_PER_HOUR  optional, default 50 signups per hour in total
 *   RESEND_*             see ../_shared/resend.ts
 *   DB_SECRET_KEY        optional, see ../_shared/supabase.ts
 *
 * Deploy: supabase functions deploy waitlist-signup --no-verify-jwt
 */

import { db, ensureOk, hourStamp, markConfirmed, env } from '../_shared/supabase.ts';
import { createContact, sendConfirmation } from '../_shared/resend.ts';

// Limits match the form's maxlength attributes in index.html.
const MAX_NAME = 100;
const MAX_EMAIL = 254;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VARIANTS = new Set(['A', 'B']);

const HOUR_MS = 60 * 60 * 1000;
const KEEP_ATTEMPTS_MS = 24 * HOUR_MS;

type Signup = { name: string; email: string; variant: string | null };
type Existing = { id: number; confirmation_sent_at: string | null };

function limit(name: string, fallback: number): number {
  const value = Number(Deno.env.get(name));
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

// ---------------------------------------------------------------- CORS

function allowedOrigin(req: Request): string | null {
  const origin = req.headers.get('Origin');
  if (!origin) return null;
  const allowed = (Deno.env.get('ALLOWED_ORIGINS') ?? '')
    .split(',').map((o) => o.trim()).filter(Boolean);
  return allowed.includes(origin) ? origin : null;
}

function json(body: unknown, status: number, origin: string | null): Response {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Vary: 'Origin' };
  if (origin) headers['Access-Control-Allow-Origin'] = origin;
  return new Response(JSON.stringify(body), { status, headers });
}

// ---------------------------------------------------------------- validation

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** The cleaned signup, or the name of the first field that fails. */
function validate(body: Record<string, unknown>): Signup | { field: string } {
  const name = text(body.name);
  const email = text(body.email).toLowerCase();
  const variant = text(body.variant);

  if (!name || name.length > MAX_NAME) return { field: 'name' };
  if (!email || email.length > MAX_EMAIL || !EMAIL_RE.test(email)) return { field: 'email' };
  if (variant && !VARIANTS.has(variant)) return { field: 'variant' };

  return { name, email, variant: variant || null };
}

// ---------------------------------------------------------------- rate limit (signup_attempts)

/** The visitor's IP as forwarded by Supabase's edge, or null if absent. */
function clientIp(req: Request): string | null {
  const forwarded = req.headers.get('x-forwarded-for');
  const ip = forwarded?.split(',')[0]?.trim();
  return ip || null;
}

async function hashIp(ip: string): Promise<string> {
  const data = new TextEncoder().encode(`${env('RATE_LIMIT_SALT')}:${ip}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Rows in signup_attempts matching the filter (exact count from Content-Range). */
async function countAttempts(filter: string): Promise<number> {
  const res = await ensureOk(
    await db(`signup_attempts?select=id&${filter}&limit=1`, { headers: { Prefer: 'count=exact' } }),
    'Count attempts',
  );
  await res.body?.cancel();
  const total = res.headers.get('content-range')?.split('/')[1];
  return Number(total) || 0;
}

/**
 * True when this signup is over a limit. Otherwise records the attempt (with
 * the hashed IP) and clears attempts older than 24h, then returns false.
 */
async function rateLimited(ipHash: string | null): Promise<boolean> {
  const since = encodeURIComponent(new Date(Date.now() - HOUR_MS).toISOString());

  if (await countAttempts(`created_at=gte.${since}`) >= limit('RATE_LIMIT_PER_HOUR', 50)) return true;
  if (ipHash && await countAttempts(`created_at=gte.${since}&ip_hash=eq.${ipHash}`) >= limit('RATE_LIMIT_PER_IP', 3)) {
    return true;
  }

  await ensureOk(
    await db('signup_attempts', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ ip_hash: ipHash }),
    }),
    'Record attempt',
  );
  const old = encodeURIComponent(new Date(Date.now() - KEEP_ATTEMPTS_MS).toISOString());
  await ensureOk(await db(`signup_attempts?created_at=lt.${old}`, { method: 'DELETE' }), 'Clean attempts');
  return false;
}

// ---------------------------------------------------------------- waitlist rows

async function findByEmail(email: string): Promise<Existing | null> {
  const res = await ensureOk(
    await db(`waitlist?select=id,confirmation_sent_at&email=eq.${encodeURIComponent(email)}&limit=1`),
    'Lookup',
  );
  const rows: Existing[] = await res.json();
  return rows[0] ?? null;
}

/** Inserts the signup and returns its row id; "duplicate" if the unique email index rejects it. */
async function insertSignup(signup: Signup): Promise<number | 'duplicate'> {
  const res = await db('waitlist?select=id', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(signup),
  });
  if (res.status === 409) return 'duplicate'; // two submits racing past the lookup
  await ensureOk(res, 'Insert');
  const [row] = await res.json();
  return row.id;
}

/** Contact + email (+ stamp once sent). Never throws: failures are logged. */
async function confirm(rowId: number, signup: Signup, idempotencyKey: string): Promise<void> {
  const [contact, email] = await Promise.allSettled([
    createContact(signup),
    sendConfirmation(signup, idempotencyKey).then(() => markConfirmed(rowId)),
  ]);
  if (contact.status === 'rejected') console.error(contact.reason);
  if (email.status === 'rejected') console.error(email.reason);
}

// ---------------------------------------------------------------- handler

Deno.serve(async (req) => {
  const origin = allowedOrigin(req);

  if (req.method === 'OPTIONS') {
    if (!origin) return new Response(null, { status: 403 });
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'content-type',
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin',
      },
    });
  }

  if (req.method !== 'POST') return json({ error: 'method' }, 405, origin);
  if (!origin) return json({ error: 'origin' }, 403, null);

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    body = parsed;
  } catch {
    return json({ error: 'invalid_json' }, 400, origin);
  }

  // Honeypot: a hidden field only bots fill in.
  if (text(body.website)) return json({ ok: true }, 200, origin);

  const signup = validate(body);
  if ('field' in signup) return json({ error: 'invalid', field: signup.field }, 400, origin);

  let rowId: number;
  let idempotencyKey: string;
  try {
    const ip = clientIp(req);
    if (!ip) console.warn('No x-forwarded-for header: only the hourly cap applies');
    if (await rateLimited(ip ? await hashIp(ip) : null)) {
      return json({ error: 'rate_limited' }, 429, origin);
    }

    const existing = await findByEmail(signup.email);
    if (existing?.confirmation_sent_at) return json({ error: 'duplicate' }, 409, origin);

    if (existing) {
      // On the list but the email never went out: send it again. The key
      // changes each hour so an earlier failed try doesn't block this one.
      rowId = existing.id;
      idempotencyKey = `waitlist-confirm-${rowId}-${hourStamp()}`;
    } else {
      const inserted = await insertSignup(signup);
      if (inserted === 'duplicate') return json({ error: 'duplicate' }, 409, origin);
      rowId = inserted;
      idempotencyKey = `waitlist-confirm-${rowId}`;
    }
  } catch (err) {
    console.error(err);
    return json({ error: 'server' }, 500, origin);
  }

  await confirm(rowId, signup, idempotencyKey);
  return json({ ok: true }, 200, origin);
});
