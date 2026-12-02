# Deploy & test — UGC Hoox landing page

> **Status (2026-11-30): Netlify deployment is on hold, and Netlify Forms is no
> longer used.** The waitlist form submits only to Supabase; a Database Webhook
> runs the `waitlist-resend` Edge Function, which sends the Resend confirmation.
> The Netlify steps below are kept for when hosting resumes; skip the
> Netlify Forms parts.

The site is a static page (`index.html`, `css/`, `js/` at the repo root). Netlify's
build only copies those into `dist/`, injects Supabase credentials, and publishes `dist/`.
Signups go to a **Supabase `waitlist` table** (then Resend via the Edge Function);
a CTA A/B test tags each signup with a `variant` (`A` = "Get Early Access",
`B` = "Join the Waitlist").

> Forms and the injected Supabase credentials only exist on the **deployed**
> Netlify site — a local `python3 -m http.server` returns 501 on POST and cannot
> test submissions.

## 1. Point Netlify at this repo

Repo: `MarcusPham02/ugc-hoox-landing` (the local `origin`).

- Existing site: Netlify → **Site config → Build & deploy → Link to a different
  repository** → pick `ugc-hoox-landing`.
- Or new site: **Add new site → Import from Git** → `ugc-hoox-landing`.
- **Leave build settings blank** (including base directory) — the root
  `netlify.toml` supplies `publish` (`dist`) and the build command.

## 2. Environment variables (Netlify → Site config → Environment variables)

```
SUPABASE_URL       = https://<your-ref>.supabase.co
SUPABASE_ANON_KEY  = eyJ...            # anon / public key
```

The build `sed`-injects these into `index.html` (replacing the
`YOUR_SUPABASE_*` placeholders). If unset, every signup fails — Supabase is
the only destination.

## 3. Supabase (SQL editor)

The `waitlist` table already exists (name, email, message, created_at). Add the
A/B column:

```sql
alter table waitlist add column if not exists variant text;
```

Confirm anonymous inserts are allowed (needed so the public anon key can write).
Only if a submit errors with a policy message:

```sql
alter table waitlist enable row level security;
create policy "anon insert waitlist" on waitlist
  for insert to anon with check (true);
```

## 4. (Optional) Email on signup

Netlify Forms notifications no longer apply. Watch new signups in the Resend
contacts (or segment) the Edge Function creates, or in the `waitlist` table.

## 5. Test end-to-end

1. Deploy (auto on push once linked). Open the **live** URL.
2. Submit the form — expect success with no 501.
3. Verify it landed:
   - Supabase → **Table Editor → `waitlist`** — the row incl. `variant`.
   - Counts:
     ```sh
     export SUPABASE_URL="https://<your-ref>.supabase.co"
     export SUPABASE_SERVICE_KEY="<service_role key>"   # NOT the anon key; never commit
     bash scripts/waitlist-count.sh
     ```
4. A/B sanity (live console): `localStorage.setItem('ugchoox_ab_cta','B'); location.reload()`
   — all CTAs flip to variant B, and a submit records `variant=B`.

## Reading A/B results

Simple comparison (assignment is ~50/50, so compare raw counts):

```sql
select coalesce(variant,'(none)') as variant, count(*) as signups
from waitlist group by variant order by variant;
```

Or `bash scripts/waitlist-count.sh` (prints total + A + B).

## Resend — confirmation email + contacts

Each new `waitlist` row triggers a Supabase **Database Webhook** → Edge Function
[`waitlist-resend`](supabase/functions/waitlist-resend/index.ts), which creates a
Resend contact and emails the signup a "You're on the list" confirmation. The
front-end is unchanged — it only needs the Supabase insert to succeed.

1. **Resend:** verify a sending domain (Domains), create an API key, and
   optionally a **Segment** called "Waitlist" (note its ID).
2. **Supabase CLI:** `brew install supabase/tap/supabase`, `supabase login`,
   `supabase link --project-ref <your-ref>`.
3. **Secrets + deploy** (from the repo root):
   ```sh
   supabase secrets set RESEND_API_KEY=re_... \
     RESEND_FROM="UGC Hoox <hello@yourdomain.com>" \
     WEBHOOK_SECRET="$(openssl rand -hex 24)" \
     RESEND_SEGMENT_ID=<segment id>          # optional
   supabase functions deploy waitlist-resend --no-verify-jwt
   ```
   Keep a copy of the `WEBHOOK_SECRET` value for the next step.
4. **Webhook:** Supabase → Database → Webhooks → Create. Table `waitlist`,
   event **Insert**, HTTP POST to
   `https://<your-ref>.supabase.co/functions/v1/waitlist-resend`, header
   `Authorization: Bearer <WEBHOOK_SECRET>`.
5. **Test:** in the SQL editor,
   `insert into waitlist (name, email, variant) values ('Test', '<your email>', 'A');`
   → check your inbox, Resend → Contacts, and Supabase → Edge Functions → Logs.

To run the function locally: put the secrets in `supabase/.env` (gitignored),
`supabase functions serve waitlist-resend --env-file supabase/.env`, then POST a
sample payload to `http://localhost:54321/functions/v1/waitlist-resend`.
