# Syok 3D Studio

The browser-based 3D modelling code behind [Syok 3D Studio](https://syok-ai.com/syok-3d-studio), part of [Syok AI](https://syok-ai.com).

Open a 3D file (GLB/glTF, OBJ, STL, PLY), edit it, and download it again. Everything runs in your browser on your own device. Nothing is uploaded unless you choose to share or to use an AI step with your own key.

## What is in this repository

- `app/mesh3d.js`: the main 3D Studio screen.
- `app/mesh3d-core.js`: the editing operations (plain code, no browser needed).
- `app/mesh3d-pro.js` and `app/mesh3d-pro-core.js`: the Pro screen and its operations (hole, combine, hollow, print checks and exports).
- `app/mesh3d-astra.js`: the AI assistant step. It uses your own AI key.
- `test/`: the tests for the above.
- `NOTICE-manifold.md`: third-party notice for the Manifold cutting engine (Apache-2.0).

## Status

This is a code release of one part of Syok 3D Studio. It is not a complete standalone app: the page that loads these files, and the Manifold engine files, are not included here. Get the engine from the official `manifold-3d` package (version 3.5.5 is the one the notice describes).

## Keys

No keys are stored in this code. The AI steps use keys you enter yourself, kept in your own browser.

## Licence

MIT. See `LICENSE`. Manifold is Apache-2.0 (see the notice).
