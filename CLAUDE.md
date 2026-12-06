# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Static landing page for **UGC Hoox** (older copy says "UGX HOOX" / "UGC Rights") — a waitlist/marketing site for a brand-deal calendar for UGC creators (see Positioning). Vanilla HTML + CSS + JS, no framework, no bundler, no package.json, no tests, no linter. Hosting is undecided (Netlify is on hold — see Deploy).

## Layout

The site lives at the repo root: [index.html](index.html), [credits.html](credits.html) (photo credits), [css/](css/), [js/](js/), [assets/](assets/) (`assets/moments/` scroll-moment runtime, `assets/img/` photos). Everything else (`DEPLOY.md`, `supabase/`, `.claude/`, `.taste-skill/`, this file) is repo-internal and is **not** published — the [netlify.toml](netlify.toml) build copies only `index.html`, `credits.html`, `css/`, `js/`, `assets/` into `dist/` and publishes `dist/`. A new site asset outside those paths must be added to that `cp` in the build command.

- [index.html](index.html) — single page. Sections: `#hero`, `#how-it-works`, `#creator`, `#questionnaire` (FAQ), `#contact` (waitlist form). Nav `href="#…"` targets must match these IDs.
- [css/main.css](css/main.css) — `:root` tokens, typography, resets. [css/components.css](css/components.css) — section styles (largest file, ~1700 lines; the A/B CTA rules are at the very end). [css/animations.css](css/animations.css) — keyframes + `.reveal*` rules. [css/responsive.css](css/responsive.css) — mobile-first media queries.
- [js/](js/) — three independent IIFE modules loaded in order at the bottom of `index.html`: `scroll-reveal.js`, `demo-interactive.js`, `form-handler.js`. No imports between them, and no external JS dependencies (supabase-js was removed; the form uses plain `fetch`).

## Running locally

```sh
python3 -m http.server 8000   # from the repo root, then open http://localhost:8000
```

The waitlist form shows its error message locally because `index.html` holds the `YOUR_SUPABASE_URL` placeholder. To test a real signup, temporarily paste the project URL into `index.html` (and have `http://localhost:8000` in the function's `ALLOWED_ORIGINS`), then revert before committing; the full end-to-end checklist is in [DEPLOY.md](DEPLOY.md).

To check what actually ships, run the `command` from [netlify.toml](netlify.toml) locally (it builds `dist/`; on macOS `sed -i` needs `sed -i ''`).

Design QA — the **taste-skill** plugin's browser checker (needs Node 22+ and Chrome; there is no other test suite). It serves the file itself and prints PASS/WARN/FAIL per rule at 1440/1024/820/768/390:

```sh
S=~/.claude/plugins/cache/taste-skill/taste-skill/2.5.1/skills/taste-skill
node $S/scripts/consistency.mjs index.html --page software --category "brand deal calendar" --audience "UGC creators" --out .taste-skill/check --profile .taste-skill/chrome
```

Many FAILs are the skill's own house rules (`section-height`, `container-edges`, `one-section`, copy rules), not bugs. The ones that matter here: `off-viewport`, `tap-size`, `contrast` / `button-contrast`, `hidden-content`, `focus-visible`, `menu-toggle`, `pinned`, `reduced-motion`, `img-alt`, `same-action`. `focus-visible` "lands on something you cannot see" is a smooth-scroll timing artifact. To check both A/B variants, run it on two scratch copies whose head script forces `v = 'A'` / `'B'`. `.taste-skill/` is gitignored.

Edge Function (Supabase CLI):

```sh
supabase functions serve waitlist-signup --env-file supabase/.env   # local; ALLOWED_ORIGINS goes in supabase/.env
supabase functions deploy waitlist-signup --no-verify-jwt           # the page sends no key, so the gateway JWT check is off
supabase functions deploy waitlist-resend-pending --no-verify-jwt   # admin; guarded by the ADMIN_SECRET header
supabase functions deploy ab-view --no-verify-jwt                   # counts one A/B view per new visitor
supabase functions deploy waitlist-stats --no-verify-jwt            # admin; A/B results
```

## How the page wires together

1. **Scroll reveal** ([scroll-reveal.js](js/scroll-reveal.js)) — `IntersectionObserver` adds `.active` to `.reveal` / `.reveal-scale` elements at 15% visibility, once (`config.once = true`). The hidden start state applies only under `html.js-reveal`, which the `<head>` script adds and removes again on `load` unless `scroll-reveal.js` sets `window.__ugcRevealReady` — so content stays visible with JS off or the script broken. Keep new hidden-until-revealed rules behind `.js-reveal`. The same file drives the header: below 1024px `#mainNav` becomes a full-screen sheet toggled by `#hamburger` (keeps `aria-expanded` in sync; Escape / outside tap closes). A `.skip-link` → `<main id="main">` is the first Tab stop.
2. **Hero mock is static; How it works is a scroll moment** — the hero app window (`.app-window`, `.app-cal`, `.deal-chip--due|live|paid|overdue`) is plain HTML/CSS with no JS. `#how-it-works` is taste-skill's **`pinned-chapters`** moment (`data-moment="pinned-chapters"`, `.mo-pc__step` × 3, each with a `figure.mo-pc__visual` photo): [assets/moments/moments.js](assets/moments/moments.js) (ES module, loaded last) pins the section from 1024px wide and opens the steps one by one while the photo crossfades; phones / reduced motion / no-JS get static rows. Files under `assets/moments/` are vendored from taste-skill 2.5.1 — don't edit them; the token bridge mapping its `--ink`/`--accent`/`--s-*` names onto ours is the `.how-section` block in `components.css`. Its photos are licensed Wikimedia Commons stand-ins (`assets/img/photo-f*.jpg`), credited on `credits.html` via one footer link — replace a photo's files to swap it, and update `credits.html` if the source changes. Don't add `.reveal` inside this section (the moment does its own reveal). [demo-interactive.js](js/demo-interactive.js) is **dormant**: it drives an old tabbed Hook Analyzer demo and returns early because `.pillar-demo` isn't in the markup. Its CSS (and the old `.pricing-*` / `.input-area` / `.results-area` rules) are still in `components.css` but unused.
3. **FAQ + waitlist form** ([form-handler.js](js/form-handler.js)) — accordion (`.question-item` → `.question-header`), plus `#contact` submit, which POSTs JSON `{name, email, variant, website}` to the **`waitlist-signup` Edge Function** ([supabase/functions/waitlist-signup/index.ts](supabase/functions/waitlist-signup/index.ts)) with **no key** (the page holds no Supabase key at all). The function is the only writer: CORS allow-list (`ALLOWED_ORIGINS` secret), validation (name 1–100, email ≤254 + format, variant A/B/empty — keep in sync with the inputs' `maxlength`), honeypot (`website` filled → fake 200, nothing stored), duplicate email → 409, insert with the project's secret key from the auto-injected `SUPABASE_SECRET_KEYS` (optional `DB_SECRET_KEY` override; legacy `SUPABASE_SERVICE_ROLE_KEY` as last fallback — see `dbKey()`). The client maps 200 → success, 409 → "already on the list", 429 → "too many signups", 400 `{field}` → that field's error. The form has name + email only (the message box was removed). Don't re-add `data-netlify` / `form-name`, and don't write to the table from the browser.
4. **CTA A/B test** — an inline `<head>` script in `index.html` assigns a sticky 50/50 variant (`localStorage` key `ugchoox_ab_cta`) and sets `data-ab-cta="A|B"` on `<html>` before paint. CTAs with class `.ab-cta` contain both `<span class="ab-a">` and `<span class="ab-b">` labels; CSS at the end of `components.css` shows one. Every CTA — header `.btn-waitlist`, hero `.hero-cta-btn`, `.story-cta`, and the form's submit `.btn-primary` — uses the same label per variant (A "Get Early Access", B "Join the Waitlist") and the same flat look (`#F97316` fill, slate text for contrast, 8px corners, 48px tall; header 44px); keep them identical. The variant is written into the hidden `#abVariant` form field and stored as `variant` on the Supabase row. If storage is blocked the head script picks a random variant per load (keeps the split fair) and no view is counted. A new CTA joins the test only if it uses this markup.

## Deploy & Supabase credentials

- **Keys never go in the page or the repo.** `index.html` ships one placeholder, `window.SUPABASE_URL = 'YOUR_SUPABASE_URL'` (the project URL — an address, not a key); the host fills it in at build time (netlify.toml `sed`-replaces it from the `SUPABASE_URL` env var — **keep the placeholder byte-for-byte**). Every key (Supabase's own secret keys, which Supabase injects; later `RESEND_API_KEY`, …) lives only in **Supabase function secrets** (`supabase secrets set`), used inside Edge Functions. New server-side needs get a new Edge Function, not a key in the page. The netlify.toml step that replaces `YOUR_SUPABASE_ANON_KEY` is now a no-op.
- **Netlify deployment is on hold** (since 2026-11-30). `netlify.toml` is kept only as the reference build (copy to `dist/` + inject the project URL); any host that serves `dist/` with `SUPABASE_URL` injected works.
- **Backend rule: no SQL in the repo.** Server-side behavior lives in Supabase Edge Functions under `supabase/functions/`. The `waitlist` table (id, created_at, name, email unique, variant) is created once in the Supabase dashboard with **RLS on and no policies**, so no public key can read or write it; only Edge Functions (with the project's secret key) touch it. Setup steps in [DEPLOY.md](DEPLOY.md).
- **Claude writes Edge Function and page code but does not change the live Supabase project**: no `supabase functions deploy`, `secrets set`, SQL or dashboard changes. Hand the user exact steps instead (setup SQL goes in chat only, never into a repo file). This is the project's `grill-me` skill rule ([.claude/skills/grill-me](.claude/skills/grill-me)), which also runs larger work phase by phase, with the user defining the phases and approving each plan before code.
- **Abuse limits + recovery:** `waitlist-signup` records each validated attempt in `signup_attempts` (hashed IP via `RATE_LIMIT_SALT`, 24h retention) and answers 429 over 3/IP/hour or 50/hour total (`RATE_LIMIT_PER_IP` / `RATE_LIMIT_PER_HOUR` secrets). `waitlist.confirmation_sent_at` is stamped once Resend accepts the email; a re-signup with no stamp re-sends instead of 409, and the admin function [waitlist-resend-pending](supabase/functions/waitlist-resend-pending/index.ts) (header `x-admin-secret: ADMIN_SECRET`, no CORS) sends all unstamped rows. Shared DB/Resend code lives in [supabase/functions/_shared/](supabase/functions/_shared/) (Resend calls retry 429/5xx up to 3× with the same Idempotency-Key).
- **Resend:** after a successful save, `waitlist-signup` adds a Resend contact (segment `RESEND_SEGMENT_ID`) and sends the confirmation email from `RESEND_FROM` (optional `RESEND_REPLY_TO`; idempotent per row id; signed by `SIGN_OFF` in `_shared/resend.ts`). Resend failures are logged only — the signup still returns 200. Secrets `RESEND_API_KEY` / `RESEND_FROM` / `RESEND_SEGMENT_ID` / `RESEND_REPLY_TO` live in Supabase. The front-end never calls Resend.
- Signup notifications: watch the `waitlist` table or Resend → Audience (Waitlist segment).
- **A/B results:** the admin function [waitlist-stats](supabase/functions/waitlist-stats/index.ts) (`x-admin-secret`) returns visitors / signups / confirmed / conversion % per variant and a two-proportion z-test verdict. Visitors come from [ab-view](supabase/functions/ab-view/index.ts): the page posts `{variant}` once, only when the head script has just assigned *and stored* a variant (`window.__abNewVisitor`); rows in `ab_views` hold only the variant. Rates use signups since the first `ab_views` row.

## Design tokens — known mismatch

The accent is **"Sunset Orange"** (`#F97316`, mint `#12B886` for booked/paid) on **cool slate neutrals**, but `:root` variable *names* in [main.css](css/main.css) are legacy — `--accent-blue` holds `#F97316`, `--accent-dark` holds `#EA580C`, and `--soft-beige` / `--warm-beige` / `--medium-gray` now hold slate values. When editing colors, change the **value** under the existing name; don't add new variables because a name reads wrong. Deal-status chip colours (due orange, live sky, paid mint, overdue red) are hardcoded on `.deal-chip--*`.

## Positioning

UGC Hoox is pitched as **software**: it connects to a creator's inbox, auto-extracts brand deals (brand, deliverables, deadlines, rate, usage), and puts them on one calendar plus a deal pipeline. The story is **inbox → extracted deal → calendar** — hero, the 3-step How it works and the FAQ all follow it; keep How it works short (no feature grid — removed on request). The old AI **pitch writer, Hook Analyzer and Community pillars are dropped**; don't reintroduce them in copy. Inbox claims in the copy ("read-only", "Gmail first, Outlook next") are product promises — confirm with the user before strengthening them. Sample brands in the hero mock (Lumi, Peak Fit, Brewly, Nomad Bags) are fictional.

## Subagent ownership model

[.claude/agents/](.claude/agents/) defines subagents with **non-overlapping file ownership**:

- **html-content** — `index.html` (structure, copy, nav, form markup)
- **css-design** — `css/*.css` (tokens, layout, responsive, palette)
- **js-interactive** — `js/*.js` (reveal, demo, accordion, form behavior)
- **email-form** — the waitlist form across markup + JS + the `waitlist-signup` Edge Function
- **qa-review** — read-only; reports findings for the owner to fix

Flag cross-boundary changes to the owning agent rather than editing across. [.claude/AGENT-TEAMS.md](.claude/AGENT-TEAMS.md) is the coordination reference.

- Apart from the waitlist functions, `ab-view`, `waitlist-stats` and `_shared/` (email-form), nothing in [supabase/](supabase/) has an owner agent; edit it directly.
- When positioning, section IDs or markup hooks change, update the agent prompts too. They repeat these details and go stale otherwise.

## History

The page began from a hook-analyzer brief, then became an AI pitch writer (Aug 2026), and was repositioned to inbox → deals → calendar in Nov 2026. Old CSS and the dormant demo JS from those phases still exist; don't treat them as current intent.
