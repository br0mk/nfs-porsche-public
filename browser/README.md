# Browser shell and hosting

Source snapshot of the browser UI and Cloudflare Worker for nfspu.xyz and
nfspu.online. This directory contains no game executable, translated game code,
WASM binary, game resources or credentials. It requires a separately supplied,
compatible browser game build.

## Changes

- Fullscreen uses the available width and height. Original graphics stretch the
  4:3 frame; Enhanced expands the horizontal race view using the game host's
  existing projection hook. Enhanced menus retain 4:3 framing.
- Both hamburger buttons sit at 30% of the window height. Fullscreen is directly
  below the left button. Controls and logs can be collapsed independently.
- Desktop touch controls start disabled and overlay the game when enabled.
  Touch steering and phone tilt send proportional input through an optional
  `_web_set_steering` host export, with a digital fallback for older builds.
- Browser-language detection, ten interface languages, stored preferences and
  cross-domain redirect safeguards are included.
- Vertex headlights are enforced through the existing host environment hook.
  Storage failures return a retryable 503 rather than an uncaught Worker error.
- Enhanced is available on the preview Worker and localhost. Production hosts
  force Original and hide the graphics switch until further testing.

Enhanced preview defaults use screen resolution, original textures and Glide
filtering, with MSAA disabled. Texture packs require an explicit `texpack=1`.
The page, gpu.js and WASM producer must come from the same build: a stale producer
with a newer texture packet layout caused the white textures and broken glyphs.
The isolated GPU module must not receive the page's input/localization bridges.

## Checks

Run from this directory with Node 24 or later:

    node tests/languages.mjs
    node tests/mobile-input.mjs
    node tests/presence.mjs
    python3 tests/presence-snapshot.py
    node tests/release.mjs
    node tests/storage-errors.mjs
    node tests/gpu-script.mjs

Chrome checks on November 30, 2026 covered menu fonts/textures, a wide Cote d'Azur
race with corner HUD, and selecting Enhanced -> Original restart. Full campaign,
physical mobile devices and prolonged runs remain unverified. Fullscreen stretch
and toolbar positioning passed source checks and still need broader visual QA.

## Local preview

    node scripts/local_preview.mjs --build <build-directory> --web <page-directory> --disc <game-directory> --port 8796

Open `http://127.0.0.1:8796/?gpu=1`. Local game files are used by this preview;
none are included here.

## Cloudflare deployment

Create an ignored `.env.prod` in this directory with CLOUDFLARE_ACCOUNT_ID and
CLOUDFLARE_API_TOKEN. The API helper reads only its four named credential keys.
Do not commit the file. Existing production deployments also require an R2 bucket
and may have a D1 PRESENCE binding. Deployment preserves unmanaged bindings.

Set NFSPU_GAME_SOURCE to the separate game checkout. NFSPU_DISC_SOURCE selects a
locally supplied game folder for a full upload. Before first use, configure an
ignored deployment/game-release.json with the existing `release` and `disc`
prefixes. Existing deployment state and historical Worker snapshots are omitted.

    python3 scripts/deploy_game.py --preview

Only after browser validation:

    python3 scripts/deploy_game.py --promote

Preview uploads the matching build and page assets together. It preserves the
existing game folder prefix and does not switch production domains. New release
Worker snapshots are written locally to ignored deployment/releases. Rollback
requires retaining those snapshots. Do not regenerate English pages without
reviewing the resulting source against localization transformations.

Presence totals use one D1 snapshot shared by both domains. Refreshes are atomic
and limited to once every 60 seconds; displayed totals can lag by that interval.
Apply deployment/presence-schema.sql before deploying this Worker revision.
