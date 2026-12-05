# Matt Briselli — Personal Website (`mattbriselli.com`)

A minimalist, editorial personal website, interactive world photo heatmap, and stitched résumé built with semantic HTML, layered modern CSS, vanilla JavaScript, and machine-readable SEO / AI Agent feeds—zero build steps required.

Live at **[https://mattbriselli.com](https://mattbriselli.com)** (hosted on Cloudflare Workers Static Assets).

## Files & Architecture

- [`index.html`](./index.html) — Main website featuring a compact intro, **01 · Explorer + Photographer (`#map` / `#photos`)**, **02 · Software Engineer + Technical Program Manager (`#coder` / `#projects`)**, and **03 · Eclectic (`#eclectic` / `#letterboxd`)**, plus Schema.org `ProfilePage` + `Person` JSON-LD, guarded Cloudflare Web Analytics, and metadata-only career status.
- [`styles.css`](./styles.css) — Layered modern CSS (`@layer base, theme, layout, components, utilities;`) with warm editorial paper light mode, deep ink dark mode (`light-dark()`), Forced Colors Mode support, and `@media print` styling.
- [`script.js`](./script.js) — Two-state theme toggle, print handler, interactive Leaflet + Natural Earth GeoJSON + HTML5 Canvas world atlas (Google Maps, Flighty flight routes, and Foursquare Swarm check-ins) & multi-photo slideshow, plus Letterboxd film archive & curated lists.
- [`data/maps-index.json`](./data/maps-index.json) — Lightweight Google Maps Local Guide Level 10 index paired with [`data/maps-pins.json`](./data/maps-pins.json), [`data/flighty-routes.json`](./data/flighty-routes.json), and [`data/letterboxd-reviews.json`](./data/letterboxd-reviews.json) / [`data/letterboxd-lists.json`](./data/letterboxd-lists.json) (zero binary photos stored in Git).
- [`data/world-countries.json`](./data/world-countries.json), [`data/us-states.json`](./data/us-states.json), & [`data/canada-provinces.json`](./data/canada-provinces.json) — Natural Earth vector boundaries for visited country, 50-state, and Canadian province highlighting.
- [`scripts/`](./scripts/) — Zero-dependency Node CLIs for syncing Google Maps (`sync-maps-index.mjs`), Flighty (`sync-flighty.mjs`), Foursquare Swarm (`sync-swarm-api.mjs`), and Letterboxd (`sync-letterboxd.mjs` / `sync-letterboxd-rss.mjs`), plus the Cloudflare Worker (`worker.js`) and static asset staging (`stage-dist.mjs`).
- [`llms.txt`](./llms.txt) & [`resume.json`](./resume.json) — Structured Markdown and JSON Resume feeds for LLMs, AI search engines, and recruiting agents.
- [`AGENTS.md`](./AGENTS.md) — Workspace instructions for keeping recent work synchronized across Antigravity projects.

## Local Preview

```sh
python3 -m http.server 8080
```

## Updating Google Maps Dispatches

```sh
# Print browser console snippet to grab new places from your Maps Contributor tab
node scripts/sync-maps-index.mjs --snippet

# Merge exported JSON or Google Takeout Reviews.json
node scripts/sync-maps-index.mjs path/to/maps-places.json
```
