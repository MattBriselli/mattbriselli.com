# Personal Website — Agent & Cross-Project Guidelines

## Overview
This repository (`mattbriselli.com`) hosts **Matt Briselli's** personal website, stitched curriculum vitae (Tech, Science, and Theatre), travel ledger, and machine-readable SEO/Agent feeds (`llms.txt`, `resume.json`, Schema.org JSON-LD).

## Keeping Recent Work Synchronized
Whenever significant milestones, launches, or new projects are completed across Matt's Dev workspace (such as updates to `JustExplore`, `Mom` / Arioso String Quartet, `GamerBoy`, `Eat Brand Bite`, or new repositories):
1. Update **both** the main site (`index.html` — **02 · Software Engineer + Technical Program Manager (`#coder`)**) **and** the hidden 2002 Easter egg page (`neomatt.html` — **02 · Matt's Coding Shop & Career Quest Log** and any matching bio/travel/link updates).
2. Sync the machine-readable agent feeds in `llms.txt` and `resume.json` so search engines and AI agents always have an accurate picture of Matt's latest work.
3. Never put fake or guessed numbers on either page — all stats must come from real data or live bindings.
4. **Bio & Copy Guardrails:** Never write *"Senior Technical Program Manager"* (use **L5** or **Tenured**). Prefer futureproof rounded counts (e.g., `>200` brands instead of brittle exact counts like `237`), and do not tie experimental or fan projects to Matt's full legal name unless explicitly asked.

## Deferred Work (Do Later)
- **Split the map out of `script.js`:** Everything after the map setup in `script.js` sits behind an early `return` that fires when `#leaflet-world-map` is missing or Leaflet (`window.L`) fails to load. If that happens, header link copying, the toast, the brand-click copy, and the whole Letterboxd/Movies section silently stop working too. Fix: move the map code into its own module or function (e.g. `map.js` / `initMap()`) so a map failure can only break the map. Not urgent, because Leaflet is self-hosted in `vendor/`, but do it before the next big map feature.

## Media & Artwork Rendering Rules
- **Respect Movie Posters as Art (True Proportions Only):** Movie posters MUST always be rendered in their proper proportions (such as Letterboxd's canonical `2:3` aspect ratio or the poster's intrinsic dimensions) and never stretched, smushed, or destructively cropped.
  - Always pair CSS `inline-size` / `width` sizing on `<img>` elements with `block-size: auto` (or `height: auto`) so HTML `width`/`height` attributes act purely as aspect-ratio hints and never lock one axis while CSS scales the other.
  - Never force mismatched `width` and `height` on poster images (`object-fit: fill`), and avoid `object-fit: cover` inside mismatched containers that chop off poster artwork or typography.
- **Permanent Google Maps Photo Keys Only (No Ephemeral CDN URLs):** Never store ephemeral Google Maps CDN URLs (`lh3.googleusercontent.com/grass-cs/...` or `gps-cs/...`, which expire to `403` within ~1–2 weeks) in map data files (`data/maps-*.json`), crawlers, or HTML. Always store permanent Google Maps media keys as `mk:<CIABIh...|CIHM0og...>` and resolve them on demand through `/api/map-photo?k=<key>&w=<w>&h=<h>`.

## Routing & Zero-404 Hygiene
- **Never orphan indexed routes:** Whenever renaming, retiring, or reorganizing any public page or asset URL, add a `301` redirect (or clean fallback) rather than leaving repeated 404s for search engines and God Mode alerts.
