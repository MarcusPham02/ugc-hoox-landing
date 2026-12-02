# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Static landing page for **UGC Hoox** (older copy says "UGX HOOX" / "UGC Rights") — a waitlist/marketing site for a brand-deal calendar for UGC creators (see Positioning). Vanilla HTML + CSS + JS, no framework, no bundler, no package.json, no tests, no linter. Deployed to Netlify.

## Layout

The site lives at the repo root: [index.html](index.html), [credits.html](credits.html) (photo credits), [css/](css/), [js/](js/), [assets/](assets/) (`assets/moments/` scroll-moment runtime, `assets/img/` photos). Everything else (`DEPLOY.md`, `scripts/`, `.claude/`, `.taste-skill/`, this file) is repo-internal and is **not** published — the [netlify.toml](netlify.toml) build copies only `index.html`, `credits.html`, `css/`, `js/`, `assets/` into `dist/` and publishes `dist/`. A new site asset outside those paths must be added to that `cp` in the build command.

- [index.html](index.html) — single page. Sections: `#hero`, `#how-it-works`, `#creator`, `#questionnaire` (FAQ), `#contact` (waitlist form). Nav `href="#…"` targets must match these IDs.
- [css/main.css](css/main.css) — `:root` tokens, typography, resets. [css/components.css](css/components.css) — section styles (largest file, ~1700 lines; the A/B CTA rules are at the very end). [css/animations.css](css/animations.css) — keyframes + `.reveal*` rules. [css/responsive.css](css/responsive.css) — mobile-first media queries.
- [js/](js/) — three independent IIFE modules loaded in order at the bottom of `index.html`: `scroll-reveal.js`, `demo-interactive.js`, `form-handler.js`. No imports between them. The only external dependency is `supabase-js` from jsDelivr, pinned to an exact version (currently `2.118.0`; bump it deliberately, never back to a floating `@2`), loaded just before them (exposes `window.supabase`).

## Running locally

```sh
python3 -m http.server 8000   # from the repo root, then open http://localhost:8000
```

A local server returns **501 on POST**, so the waitlist form always shows an error locally — form submission can only be tested on the deployed site (see [DEPLOY.md](DEPLOY.md) for the end-to-end checklist).

To check what actually ships, run the `command` from [netlify.toml](netlify.toml) locally (it builds `dist/`; on macOS `sed -i` needs `sed -i ''`).

Edge Function (Supabase CLI):

```sh
supabase functions serve waitlist-resend --env-file supabase/.env   # local; POST a fake webhook payload
supabase functions deploy waitlist-resend --no-verify-jwt           # auth is the WEBHOOK_SECRET header, not a JWT
```

## How the page wires together

1. **Scroll reveal** ([scroll-reveal.js](js/scroll-reveal.js)) — `IntersectionObserver` adds `.active` to `.reveal` / `.reveal-scale` elements at 15% visibility, once (`config.once = true`). A section that never appears on scroll is usually missing a `.reveal*` class.
2. **Hero mock is static; How it works is a scroll moment** — the hero app window (`.app-window`, `.app-cal`, `.deal-chip--due|live|paid|overdue`) is plain HTML/CSS with no JS. `#how-it-works` is taste-skill's **`pinned-chapters`** moment (`data-moment="pinned-chapters"`, `.mo-pc__step` × 3, each with a `figure.mo-pc__visual` photo): [assets/moments/moments.js](assets/moments/moments.js) (ES module, loaded last) pins the section from 1024px wide and opens the steps one by one while the photo crossfades; phones / reduced motion / no-JS get static rows. Files under `assets/moments/` are vendored from taste-skill 2.5.1 — don't edit them; the token bridge mapping its `--ink`/`--accent`/`--s-*` names onto ours is the `.how-section` block in `components.css`. Its photos are licensed Wikimedia Commons stand-ins (`assets/img/photo-f*.jpg`), credited on `credits.html` via one footer link — replace a photo's files to swap it, and update `credits.html` if the source changes. Don't add `.reveal` inside this section (the moment does its own reveal). [demo-interactive.js](js/demo-interactive.js) is **dormant**: it drives an old tabbed Hook Analyzer demo and returns early because `.pillar-demo` isn't in the markup. Its CSS (and the old `.pricing-*` / `.input-area` / `.results-area` rules) are still in `components.css` but unused.
3. **FAQ + waitlist form** ([form-handler.js](js/form-handler.js)) — accordion (`.question-item` → `.question-header`), plus `#contact` submit, which does **one Supabase `waitlist` insert** (Netlify Forms was removed); the Resend confirmation email follows server-side (see Deploy). Field names `name` / `email` / `message` / `variant` map to table columns; the hidden `website` input is a honeypot (filled → fake success, nothing sent). Don't re-add `data-netlify` / `form-name`.
4. **CTA A/B test** — an inline `<head>` script in `index.html` assigns a sticky 50/50 variant (`localStorage` key `ugchoox_ab_cta`) and sets `data-ab-cta="A|B"` on `<html>` before paint. CTAs with class `.ab-cta` contain both `<span class="ab-a">` and `<span class="ab-b">` labels; CSS at the end of `components.css` shows one. The variant is written into the hidden `#abVariant` form field and stored as `variant` on the Supabase row. A new CTA joins the test only if it uses this markup.

## Deploy & Supabase credentials

- `index.html` ships placeholders `window.SUPABASE_URL = 'YOUR_SUPABASE_URL'` / `window.SUPABASE_ANON_KEY = 'YOUR_SUPABASE_ANON_KEY'`. The netlify.toml build `sed`-replaces them in `dist/index.html` from Netlify env vars — **keep the placeholder strings byte-for-byte**. Unreplaced/empty values make the submit **fail with the error message** — Supabase is the only destination now.
- **Netlify deployment is on hold** (since 2026-11-30). `netlify.toml` is kept only as the reference build (copy to `dist/` + inject the Supabase keys); any host that serves `dist/` with the keys injected works.
- **Resend:** a Supabase Database Webhook on `waitlist` INSERT calls the Edge Function [supabase/functions/waitlist-resend/index.ts](supabase/functions/waitlist-resend/index.ts), which creates a Resend contact and sends the signup a confirmation email (idempotent per row id). Secrets (`RESEND_API_KEY`, `RESEND_FROM`, `WEBHOOK_SECRET`, optional `RESEND_SEGMENT_ID`) live in Supabase, not the repo. The front-end never calls Resend — it only needs the Supabase insert to succeed. Setup in [DEPLOY.md](DEPLOY.md).
- Signup notifications: watch the Resend contacts/segment or the `waitlist` table (Netlify Forms notifications no longer apply).
- `waitlist` table: name / email / message / variant / created_at; schema + RLS notes in the `form-handler.js` header and [DEPLOY.md](DEPLOY.md).
- Signup counts by variant: `bash scripts/waitlist-count.sh` (needs `SUPABASE_URL` + the **service_role** key in `SUPABASE_SERVICE_KEY`, exported in the shell only — the anon key can't SELECT).

## Design tokens — known mismatch

The accent is **"Sunset Orange"** (`#F97316`, mint `#12B886` for booked/paid) on **cool slate neutrals**, but `:root` variable *names* in [main.css](css/main.css) are legacy — `--accent-blue` holds `#F97316`, `--accent-dark` holds `#EA580C`, and `--soft-beige` / `--warm-beige` / `--medium-gray` now hold slate values. When editing colors, change the **value** under the existing name; don't add new variables because a name reads wrong. Deal-status chip colours (due orange, live sky, paid mint, overdue red) are hardcoded on `.deal-chip--*`.

## Positioning

UGC Hoox is pitched as **software**: it connects to a creator's inbox, auto-extracts brand deals (brand, deliverables, deadlines, rate, usage), and puts them on one calendar plus a deal pipeline. The story is **inbox → extracted deal → calendar** — hero, the 3-step How it works and the FAQ all follow it; keep How it works short (no feature grid — removed on request). The old AI **pitch writer, Hook Analyzer and Community pillars are dropped**; don't reintroduce them in copy. Inbox claims in the copy ("read-only", "Gmail first, Outlook next") are product promises — confirm with the user before strengthening them. Sample brands in the hero mock (Lumi, Peak Fit, Brewly, Nomad Bags) are fictional.

## Subagent ownership model

[.claude/agents/](.claude/agents/) defines subagents with **non-overlapping file ownership**:

- **html-content** — `index.html` (structure, copy, nav, form markup)
- **css-design** — `css/*.css` (tokens, layout, responsive, palette)
- **js-interactive** — `js/*.js` (reveal, demo, accordion, form behavior)
- **email-form** — the waitlist form across markup + JS + the `waitlist-resend` Edge Function
- **qa-review** — read-only; reports findings for the owner to fix

Flag cross-boundary changes to the owning agent rather than editing across. [.claude/AGENT-TEAMS.md](.claude/AGENT-TEAMS.md) is the coordination reference.

- No agent owns [supabase/](supabase/) (the Edge Function) or [scripts/](scripts/); edit those directly.
- When positioning, section IDs or markup hooks change, update the agent prompts too. They repeat these details and go stale otherwise.

## History

The page began from a hook-analyzer brief, then became an AI pitch writer (Aug 2026), and was repositioned to inbox → deals → calendar in Nov 2026. Old CSS and the dormant demo JS from those phases still exist; don't treat them as current intent.
