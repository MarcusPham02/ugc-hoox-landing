/**
 * Shared HTTP helpers for the Edge Functions.
 *
 * Public functions (called by the page): CORS restricted to ALLOWED_ORIGINS.
 * Admin functions (called by you with curl): no CORS at all, and the
 * `x-admin-secret` header must equal the ADMIN_SECRET secret.
 */

import { env } from './supabase.ts';

// ---------------------------------------------------------------- public (CORS)

/** The request's Origin if it's in ALLOWED_ORIGINS, else null. */
export function allowedOrigin(req: Request): string | null {
  const origin = req.headers.get('Origin');
  if (!origin) return null;
  const allowed = (Deno.env.get('ALLOWED_ORIGINS') ?? '')
    .split(',').map((o) => o.trim()).filter(Boolean);
  return allowed.includes(origin) ? origin : null;
}

/** JSON response; adds Access-Control-Allow-Origin when the origin is allowed. */
export function json(body: unknown, status: number, origin: string | null): Response {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Vary: 'Origin' };
  if (origin) headers['Access-Control-Allow-Origin'] = origin;
  return new Response(JSON.stringify(body), { status, headers });
}

/** CORS preflight answer: 204 for an allowed origin, else 403. */
export function preflight(origin: string | null): Response {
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

/** Parses a JSON object body, or null if it isn't one. */
export async function readObject(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed = await req.json();
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- admin

/** JSON response with no CORS headers (browsers can't read it). */
export function reply(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** Compares two strings without returning early on the first differing character. */
function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/** null when the request carries the right x-admin-secret, else the error response to return. */
export function checkAdmin(req: Request): Response | null {
  let secret: string;
  try {
    secret = env('ADMIN_SECRET');
  } catch (err) {
    console.error(err);
    return reply({ error: 'not_configured' }, 500);
  }
  return safeEqual(req.headers.get('x-admin-secret') ?? '', secret) ? null : reply({ error: 'unauthorized' }, 401);
}
