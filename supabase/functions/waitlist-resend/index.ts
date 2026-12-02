/**
 * UGC Hoox — waitlist → Resend
 *
 * Triggered by a Supabase Database Webhook on INSERT into `waitlist`.
 * For each new signup it, in parallel:
 *   1. creates a Resend contact (optionally in a "Waitlist" segment), so the
 *      Resend dashboard is where signups are monitored / emailed at launch
 *   2. sends the signup a "You're on the list" confirmation email
 *
 * Secrets (supabase secrets set ...):
 *   RESEND_API_KEY      Resend API key (sending + contacts access)
 *   RESEND_FROM         e.g. "UGC Hoox <hello@yourdomain.com>" (verified domain)
 *   WEBHOOK_SECRET      shared secret; the webhook sends "Authorization: Bearer <it>"
 *   RESEND_SEGMENT_ID   optional — segment to add contacts to
 *
 * Deploy: supabase functions deploy waitlist-resend --no-verify-jwt
 * (the webhook carries no Supabase JWT; WEBHOOK_SECRET guards the endpoint)
 */

const RESEND_API = 'https://api.resend.com';

type WaitlistRecord = {
  id: number | string;
  name: string | null;
  email: string;
  variant?: string | null;
};

type WebhookPayload = {
  type: 'INSERT' | 'UPDATE' | 'DELETE';
  table: string;
  record: WaitlistRecord | null;
};

function env(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing secret ${name}`);
  return value;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]!);
}

async function resend(path: string, body: unknown, extraHeaders: Record<string, string> = {}) {
  const res = await fetch(`${RESEND_API}${path}`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${env('RESEND_API_KEY')}`,
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { ok: res.ok, status: res.status, text };
}

// A repeat signup shouldn't count as a failure: treat "already exists" as success.
async function createContact(record: WaitlistRecord) {
  const segmentId = Deno.env.get('RESEND_SEGMENT_ID');
  const result = await resend('/contacts', {
    email: record.email,
    first_name: record.name ?? undefined,
    unsubscribed: false,
    ...(segmentId ? { segments: [segmentId] } : {}),
  });
  if (!result.ok && !/already exists/i.test(result.text)) {
    throw new Error(`Create contact failed (${result.status}): ${result.text}`);
  }
  return result;
}

async function sendConfirmation(record: WaitlistRecord) {
  const first = (record.name ?? '').trim().split(/\s+/)[0];
  const greeting = first ? `Hey ${escapeHtml(first)},` : 'Hey there,';
  const greetingText = first ? `Hey ${first},` : 'Hey there,';

  const html = `
    <div style="font-family:Inter,-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:0 auto;padding:32px 24px;color:#1A1410;">
      <h1 style="font-size:24px;margin:0 0 16px;">You're on the list 🎉</h1>
      <p style="font-size:16px;line-height:1.6;margin:0 0 16px;">${greeting}</p>
      <p style="font-size:16px;line-height:1.6;margin:0 0 16px;">
        Thanks for joining the <strong style="color:#F97316;">UGC Hoox</strong> waitlist.
        You'll be among the first to try the AI pitch writer that helps creators land paid brand deals.
      </p>
      <p style="font-size:16px;line-height:1.6;margin:0 0 24px;">We'll email you as soon as early access opens.</p>
      <p style="font-size:14px;color:#6B5D52;margin:0;">— The UGC Hoox team</p>
    </div>`;

  const text = [
    greetingText,
    '',
    "Thanks for joining the UGC Hoox waitlist. You'll be among the first to try the AI pitch writer that helps creators land paid brand deals.",
    '',
    "We'll email you as soon as early access opens.",
    '',
    '— The UGC Hoox team',
  ].join('\n');

  const result = await resend('/emails', {
    from: env('RESEND_FROM'),
    to: [record.email],
    subject: "You're on the UGC Hoox waitlist",
    html,
    text,
  }, {
    // Webhook retries re-deliver the same row; this keeps it to one email.
    'Idempotency-Key': `waitlist-confirm-${record.id}`,
  });
  if (!result.ok) {
    throw new Error(`Send confirmation failed (${result.status}): ${result.text}`);
  }
  return result;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return new Response('Method not allowed', { status: 405 });
  }

  if (req.headers.get('Authorization') !== `Bearer ${env('WEBHOOK_SECRET')}`) {
    return new Response('Unauthorized', { status: 401 });
  }

  let payload: WebhookPayload;
  try {
    payload = await req.json();
  } catch {
    return new Response('Invalid JSON', { status: 400 });
  }

  const record = payload.record;
  if (payload.type !== 'INSERT' || payload.table !== 'waitlist' || !record?.email) {
    return new Response(JSON.stringify({ skipped: true }), { status: 200 });
  }

  const [contact, email] = await Promise.allSettled([
    createContact(record),
    sendConfirmation(record),
  ]);

  if (contact.status === 'rejected') console.error(contact.reason);
  if (email.status === 'rejected') console.error(email.reason);

  const ok = contact.status === 'fulfilled' && email.status === 'fulfilled';
  return new Response(
    JSON.stringify({ contact: contact.status, email: email.status }),
    { status: ok ? 200 : 500, headers: { 'Content-Type': 'application/json' } },
  );
});
