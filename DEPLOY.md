# Deploy & test — UGC Hoox landing page

> **Status (2026-12-02): Netlify deployment is on hold.** The waitlist form
> POSTs to one Supabase Edge Function, `waitlist-signup`, which validates and
> stores the signup. No SQL lives in this repo: the table is set up once in the
> Supabase dashboard. After saving, the same function adds a Resend contact and
> sends the "You're on the list" confirmation email (no webhook).

The site is a static page (`index.html`, `css/`, `js/` at the repo root). Netlify's
build only copies those into `dist/`, injects Supabase credentials, and publishes `dist/`.
Signups go through the **`waitlist-signup` Edge Function** into a Supabase `waitlist` table;
a CTA A/B test tags each signup with a `variant` (`A` = "Get Early Access",
`B` = "Join the Waitlist").

> Locally the form shows its error message until you paste the project URL into
> `index.html` (don't commit it) and `http://localhost:8000` is in the function's
> `ALLOWED_ORIGINS`. The page holds **no Supabase key**; all keys are Supabase
> function secrets.

## 1. Point Netlify at this repo

Repo: `MarcusPham02/ugc-hoox-landing` (the local `origin`).

- Existing site: Netlify → **Site config → Build & deploy → Link to a different
  repository** → pick `ugc-hoox-landing`.
- Or new site: **Add new site → Import from Git** → `ugc-hoox-landing`.
- **Leave build settings blank** (including base directory) — the root
  `netlify.toml` supplies `publish` (`dist`) and the build command.

## 2. Environment variables (Netlify → Site config → Environment variables)

```
SUPABASE_URL       = https://<your-ref>.supabase.co   # an address, not a key
```

No key goes here: the page sends none. (`SUPABASE_ANON_KEY` is no longer used.)

The build `sed`-injects these into `index.html` (replacing the
`YOUR_SUPABASE_*` placeholders). If unset, every signup fails — Supabase is
the only destination.

## 3. Supabase: table + Edge Function (dashboard + CLI, no SQL in the repo)

1. **Project:** supabase.com → New project. Note the **project ref**, the
   **Project URL** (Settings → API). No key needs copying: Supabase injects the
   project's secret keys into every Edge Function (`SUPABASE_SECRET_KEYS`).
2. **Table:** create `public.waitlist` once — in the Table Editor, or by pasting
   the setup SQL you were given into the SQL editor (it is deliberately not kept
   in the repo). Shape:
   - `id` int8 identity primary key, `created_at` timestamptz default `now()`
   - `name` text not null, `email` text not null **unique**, `variant` text null
   - **RLS enabled, no policies.** Public keys can then neither read nor write
     the table; only the Edge Function (service role) can.
3. **CLI:** `brew install supabase/tap/supabase`, `supabase login`,
   `supabase link --project-ref <ref>`.
4. **Secrets** — every key lives here, nowhere else:
   ```sh
   supabase secrets set ALLOWED_ORIGINS="http://localhost:8000"
   # optional: DB_SECRET_KEY="sb_secret_..." to force a specific secret key;
   # by default the function uses the injected SUPABASE_SECRET_KEYS
   # when hosting is live: ALLOWED_ORIGINS="https://<domain>,https://www.<domain>" (drop localhost)
   ```
   `supabase secrets list` shows a SHA-256 fingerprint of each value, not the value.
5. **Deploy:** `supabase functions deploy waitlist-signup --no-verify-jwt` (the
   page sends no key, so the gateway JWT check must be off; the function's own
   checks guard it).
6. **Security check** (with any public key — publishable or anon — from your shell):
   ```sh
   export SUPABASE_URL="https://<ref>.supabase.co" ANON="<anon key>"
   # direct table access must fail / return nothing:
   curl -s "$SUPABASE_URL/rest/v1/waitlist?select=*" -H "apikey: $ANON" -H "Authorization: Bearer $ANON"
   # function rejects an unlisted site (403) and bad input (400):
   curl -s -X POST "$SUPABASE_URL/functions/v1/waitlist-signup" -H "apikey: $ANON" -H "Authorization: Bearer $ANON" \
     -H "Origin: https://evil.example" -H "Content-Type: application/json" -d '{"name":"x","email":"x@y.co"}'
   curl -s -X POST "$SUPABASE_URL/functions/v1/waitlist-signup" -H "apikey: $ANON" -H "Authorization: Bearer $ANON" \
     -H "Origin: http://localhost:8000" -H "Content-Type: application/json" -d '{"name":"x","email":"x@y.co","variant":"Z"}'
   ```

## 4. (Optional) Email on signup

Watch new signups in the `waitlist` table, or in Resend → Audience (the
Waitlist segment).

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

## Resend — confirmation email + contact

After a successful save, `waitlist-signup` (in parallel) adds the signup to
Resend Contacts — in the Waitlist segment if set — and sends the "You're on the
list" email, signed "The UGC Hoox team". The send carries
`Idempotency-Key: waitlist-confirm-<row id>`, so one row gets one email. If
Resend fails or isn't configured, the error is logged and the visitor still
sees success (the row is saved). Duplicates, honeypot hits and invalid input
send nothing.

1. **Resend:** domain shows **Verified** (Domains); create an API key with
   sending access (API Keys); create a segment "Waitlist" (Audience → Segments)
   and copy its ID.
2. **Secrets** (Supabase only — never in the page or repo):
   ```sh
   supabase secrets set \
     RESEND_API_KEY=re_... \
     RESEND_FROM="UGC Hoox <hello@your-domain>" \
     RESEND_SEGMENT_ID=<segment id> \
     RESEND_REPLY_TO=<inbox you read>      # optional
   ```
   `RESEND_FROM` must be on the verified domain. Change any value later with the
   same command (or `supabase secrets unset RESEND_REPLY_TO`), then redeploy.
3. **Deploy:** `supabase functions deploy waitlist-signup --no-verify-jwt`
4. **Test:** sign up with your own email → the email arrives, Resend → Emails
   shows it **Delivered**, the contact is in the Waitlist segment, and Supabase →
   Edge Functions → `waitlist-signup` → Logs show no `Resend … failed` errors.
