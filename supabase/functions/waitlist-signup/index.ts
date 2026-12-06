/**
 * UGC Hoox — waitlist signup (the only backend for the #contact form)
 *
 * The browser POSTs the form here; nothing in the page talks to the database
 * directly. Cases:
 *
 *   OPTIONS            → CORS preflight: 204 for ALLOWED_ORIGINS, else 403
 *   not POST           → 405
 *   origin not allowed → 403
 *   bad JSON           → 400 { error: "invalid_json" }
 *   honeypot filled    → 200 { ok: true }   (looks successful, stores nothing)
 *   invalid field      → 400 { error: "invalid", field }
 *   email already in   → 409 { error: "duplicate" }
 *   stored             → 200 { ok: true }
 *   database failure   → 500 { error: "server" }
 *
 * Keys: the page holds NO Supabase key — it only knows this function's URL.
 * Every key lives in Supabase function secrets and is used only here. The
 * `waitlist` table has RLS ON and NO policies, so nothing but this function
 * (with its secret key) can read or write it.
 *
 * Secrets (supabase secrets set ...):
 *   ALLOWED_ORIGINS   comma list of site origins, e.g. "http://localhost:8000"
 *   DB_SECRET_KEY     OPTIONAL override (sb_secret_...). Not needed: by default the
 *                     function uses SUPABASE_SECRET_KEYS, which Supabase injects
 *                     automatically (see dbKey()).
 *   (SUPABASE_URL is injected by Supabase automatically.)
 *
 * Deploy: supabase functions deploy waitlist-signup --no-verify-jwt
 * (the page sends no key, so the gateway's JWT check must be off; the checks
 * below — origin list, validation, honeypot, duplicates — guard the function.)
 */

// Limits match the form's maxlength attributes in index.html.
const MAX_NAME = 100;
const MAX_EMAIL = 254;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VARIANTS = new Set(['A', 'B']);

type Signup = { name: string; email: string; variant: string | null };

function env(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing env ${name}`);
  return value;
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

// ---------------------------------------------------------------- database (REST, service role)

/**
 * The key the function writes with, first match wins:
 *   1. DB_SECRET_KEY           optional override (supabase secrets set)
 *   2. SUPABASE_SECRET_KEYS    injected by Supabase: JSON of the project's secret
 *                              keys by name, e.g. {"default":"sb_secret_..."};
 *                              uses "default", else the first one
 *   3. SUPABASE_SERVICE_ROLE_KEY  legacy injected key (stops working once
 *                              legacy keys are disabled)
 */
function dbKey(): string {
  const override = Deno.env.get('DB_SECRET_KEY');
  if (override) return override;

  const injected = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (injected) {
    try {
      const keys = JSON.parse(injected);
      if (typeof keys === 'string' && keys) return keys;
      if (keys && typeof keys === 'object') {
        const value = keys.default ?? Object.values(keys)[0];
        if (typeof value === 'string' && value) return value;
      }
    } catch {
      if (injected.startsWith('sb_secret_')) return injected; // a bare key, not JSON
    }
  }

  return env('SUPABASE_SERVICE_ROLE_KEY');
}

function db(path: string, init: RequestInit = {}): Promise<Response> {
  const key = dbKey();
  // New-style keys (sb_secret_...) are not JWTs: they go in the apikey header
  // only. A legacy service_role JWT also goes in Authorization.
  const auth: Record<string, string> = key.startsWith('sb_')
    ? { apikey: key }
    : { apikey: key, Authorization: `Bearer ${key}` };
  return fetch(`${env('SUPABASE_URL')}/rest/v1/${path}`, {
    ...init,
    headers: {
      ...auth,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
}

async function emailExists(email: string): Promise<boolean> {
  const res = await db(`waitlist?select=id&email=eq.${encodeURIComponent(email)}&limit=1`);
  if (!res.ok) throw new Error(`Lookup failed (${res.status}): ${await res.text()}`);
  const rows: unknown[] = await res.json();
  return rows.length > 0;
}

/** Inserts the signup; "duplicate" if the unique email index rejects it. */
async function insertSignup(signup: Signup): Promise<'ok' | 'duplicate'> {
  const res = await db('waitlist', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(signup),
  });
  if (res.status === 409) return 'duplicate'; // two submits racing past the lookup
  if (!res.ok) throw new Error(`Insert failed (${res.status}): ${await res.text()}`);
  return 'ok';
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

  try {
    if (await emailExists(signup.email)) return json({ error: 'duplicate' }, 409, origin);
    if ((await insertSignup(signup)) === 'duplicate') return json({ error: 'duplicate' }, 409, origin);
  } catch (err) {
    console.error(err);
    return json({ error: 'server' }, 500, origin);
  }

  return json({ ok: true }, 200, origin);
});
