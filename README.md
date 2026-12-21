# Syok 3D Studio

The browser-based 3D modelling code behind [Syok 3D Studio](https://syok-ai.com/syok-3d-studio), part of [Syok AI](https://syok-ai.com).

Open a 3D file (GLB/glTF, OBJ, STL, PLY), edit it, and download it again. Everything runs in your browser on your own device. Nothing is uploaded unless you choose to share or to use an AI step with your own key.

## What is in this repository

- `app/mesh3d.js`: the main 3D Studio screen.
- `app/mesh3d-core.js`: the editing operations (plain code, no browser needed).
- `app/mesh3d-pro.js` and `app/mesh3d-pro-core.js`: the Pro screen and its operations (hole, combine, hollow, print checks and exports).
- `app/mesh3d-astra.js`: the AI assistant step. It uses your own AI key.
- `app/vendor/manifold/`: the Manifold cutting engine (manifold-3d 3.5.5, Apache-2.0, unchanged; see `NOTICE-manifold.md` and its own `LICENSE`).
- `test/`: the tests for the above.
- `.github/workflows/tests.yml`: runs every test on each pull request and each change to `main`.
- `NOTICE-manifold.md`: third-party notice for the Manifold cutting engine (Apache-2.0).

## Status

This repository is where Syok 3D Studio's code is developed and tested. Every change is tested here first; syok-ai.com only takes 3D Studio files that match this repository's `main` and passed its tests.

`syok-3d-studio/` is the standalone page served at https://syok-ai.com/syok-3d-studio (a Blender-style window layout; sign-in, AI builders and Team use the site's own sign-in through `bridge.js`). The tests of the older embedded view take the app page and shell from the live site at https://syok-ai.com/app/.

## Running the tests

```sh
npm install --no-save jsdom playwright && npx playwright install chromium
curl -fsSL https://syok-ai.com/app/ -o app/index.html
curl -fsSL https://syok-ai.com/app/shell.css -o app/shell.css
curl -fsSL https://syok-ai.com/app/shell.js -o app/shell.js
REQUIRE_BROWSER=1 M3_ALL=1 node test/mesh3d-core.test.cjs   # and the other three files in test/
```

## Keys

No keys are stored in this code. The AI steps use keys you enter yourself, kept in your own browser.

## Licence

MIT. See `LICENSE`. Manifold is Apache-2.0 (see the notice).
