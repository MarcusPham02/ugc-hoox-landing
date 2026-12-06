/**
 * Shared database helpers for the waitlist Edge Functions.
 * Talks to the Supabase REST API with the project's secret key — never a key
 * from the page. Tables (created in the dashboard, RLS on, no policies):
 *   waitlist         id, created_at, name, email (unique), variant, confirmation_sent_at
 *   signup_attempts  id, created_at, ip_hash
 *   ab_views         id, created_at, variant   (one row per new visitor)
 */

export function env(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing env ${name}`);
  return value;
}

/**
 * The key the functions use, first match wins:
 *   1. DB_SECRET_KEY           optional override (supabase secrets set)
 *   2. SUPABASE_SECRET_KEYS    injected by Supabase: JSON of the project's secret
 *                              keys by name, e.g. {"default":"sb_secret_..."};
 *                              uses "default", else the first one
 *   3. SUPABASE_SERVICE_ROLE_KEY  legacy injected key (stops working once
 *                              legacy keys are disabled)
 */
export function dbKey(): string {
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

export function db(path: string, init: RequestInit = {}): Promise<Response> {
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

/** Throws with the response text when a REST call fails. */
export async function ensureOk(res: Response, what: string): Promise<Response> {
  if (!res.ok) throw new Error(`${what} failed (${res.status}): ${await res.text()}`);
  return res;
}

/** Number of rows in `table` matching a PostgREST filter (exact, from Content-Range). */
export async function countRows(table: string, filter = ''): Promise<number> {
  const res = await ensureOk(
    await db(`${table}?select=id${filter ? `&${filter}` : ''}&limit=1`, { headers: { Prefer: 'count=exact' } }),
    `Count ${table}`,
  );
  await res.body?.cancel();
  const total = res.headers.get('content-range')?.split('/')[1];
  return Number(total) || 0;
}

/** ISO timestamp `ms` milliseconds ago, URL-encoded for a PostgREST filter. */
export function agoParam(ms: number): string {
  return encodeURIComponent(new Date(Date.now() - ms).toISOString());
}

/** Stamps a waitlist row once its confirmation email has gone out. */
export async function markConfirmed(id: number): Promise<void> {
  await ensureOk(
    await db(`waitlist?id=eq.${id}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ confirmation_sent_at: new Date().toISOString() }),
    }),
    'Mark confirmed',
  );
}

/** Current UTC hour, e.g. "2026-12-06T16" — part of re-send idempotency keys. */
export function hourStamp(): string {
  return new Date().toISOString().slice(0, 13);
}
