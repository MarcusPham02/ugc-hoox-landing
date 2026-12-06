/**
 * Shared Resend helpers: the "You're on the list" email and the Waitlist contact.
 *
 * Secrets: RESEND_API_KEY, RESEND_FROM (on the domain verified in Resend),
 * optional RESEND_SEGMENT_ID and RESEND_REPLY_TO.
 *
 * Every call retries on 429 (rate limited) and 5xx, up to MAX_TRIES, waiting
 * for Resend's retry-after header (capped) or 1s, then 2s. Callers pass the
 * same Idempotency-Key on every try, so a retry never sends a second email.
 */

import { env } from './supabase.ts';

const RESEND_API = 'https://api.resend.com';
const MAX_TRIES = 3;
const MAX_WAIT_MS = 5000;
export const SIGN_OFF = 'The UGC Hoox team';

export type Recipient = { name: string; email: string };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function retryDelay(res: Response, attempt: number): number {
  const header = Number(res.headers.get('retry-after'));
  if (Number.isFinite(header) && header > 0) return Math.min(header * 1000, MAX_WAIT_MS);
  return 1000 * 2 ** (attempt - 1); // 1s, 2s
}

async function resend(path: string, body: unknown, extraHeaders: Record<string, string> = {}) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${RESEND_API}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env('RESEND_API_KEY')}`,
        'Content-Type': 'application/json',
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    });
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= MAX_TRIES) {
      return { ok: res.ok, status: res.status, text: await res.text() };
    }
    await res.body?.cancel();
    await sleep(retryDelay(res, attempt));
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]!);
}

/** Adds the person to Resend Contacts (and the Waitlist segment, if set). */
export async function createContact(person: Recipient): Promise<void> {
  const segmentId = Deno.env.get('RESEND_SEGMENT_ID');
  const result = await resend('/contacts', {
    email: person.email,
    first_name: person.name,
    unsubscribed: false,
    ...(segmentId ? { segments: [segmentId] } : {}),
  });
  // A contact that already exists isn't a failure.
  if (!result.ok && !/already exists/i.test(result.text)) {
    throw new Error(`Resend contact failed (${result.status}): ${result.text}`);
  }
}

/** Sends the "You're on the list" email. Throws if Resend doesn't accept it. */
export async function sendConfirmation(person: Recipient, idempotencyKey: string): Promise<void> {
  const first = person.name.split(/\s+/)[0];
  const pitch =
    "We're building the tool that reads your brand emails and puts every deal, " +
    'deadline and payment on one calendar.';

  const html = `
    <div style="font-family:Inter,-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:0 auto;padding:32px 24px;color:#0F172A;">
      <h1 style="font-size:24px;margin:0 0 16px;">You're on the list 🎉</h1>
      <p style="font-size:16px;line-height:1.6;margin:0 0 16px;">Hey ${escapeHtml(first)},</p>
      <p style="font-size:16px;line-height:1.6;margin:0 0 16px;">
        Thanks for joining the <strong style="color:#F97316;">UGC Hoox</strong> waitlist. ${pitch}
      </p>
      <p style="font-size:16px;line-height:1.6;margin:0 0 24px;">We'll email you as soon as early access opens.</p>
      <p style="font-size:14px;color:#475569;margin:0;">— ${SIGN_OFF}</p>
    </div>`;

  const text = [
    `Hey ${first},`,
    '',
    `Thanks for joining the UGC Hoox waitlist. ${pitch}`,
    '',
    "We'll email you as soon as early access opens.",
    '',
    `— ${SIGN_OFF}`,
  ].join('\n');

  const replyTo = Deno.env.get('RESEND_REPLY_TO');
  const result = await resend('/emails', {
    from: env('RESEND_FROM'),
    to: [person.email],
    subject: "You're on the UGC Hoox waitlist",
    html,
    text,
    ...(replyTo ? { reply_to: replyTo } : {}),
  }, { 'Idempotency-Key': idempotencyKey });
  if (!result.ok) throw new Error(`Resend email failed (${result.status}): ${result.text}`);
}
