# Third-party notices — 3D Studio cutting engine

- `app/vendor/manifold/manifold.js` and `app/vendor/manifold/manifold.wasm` — [Manifold](https://github.com/elalish/manifold) 3.5.5 (npm package `manifold-3d`, published 13 Nov 2026), Apache License 2.0, © the Manifold authors. Copied unmodified from the npm package; the licence text is in `app/vendor/manifold/LICENSE`.
  - sha256 `manifold.js`: `ca3c8a88df63bb3083013d1eb7f700bf23216594f6e98a2566e34f55d7341ce8`
  - sha256 `manifold.wasm`: `b172438703ef72dea983481a9a0328d43a9f09e224f6ab093e7bbc99f4372314`
  - npm tarball integrity (checked when the files were copied, 10 Dec 2026): `sha512-IinnMlac/DNvde+nJTqxmqeyAA9fmFVZ9Vupqgl5juXLbh0lw5KNaPIh8BEwWIORu240D5YvH0FGw9f10uW7Yg==`
- `app/vendor/manifold/package.json` is ours: one line that tells Node these files are ES modules, so the tests can load the engine the way the browser does.

What it does: 3D Studio's cuts and joins (Hole, Combine, Hollow). It runs in the browser on the user's own device (WebAssembly); it is fetched from this site only when 3D Studio is opened, and nothing is sent anywhere. If it cannot be loaded, 3D Studio's own built-in cutter is used instead.

To update: replace the two files with those of a newer `manifold-3d` release, update the version and the checksums above, and run `node test/mesh3d-pro-core.test.cjs` and `node test/mesh3d-pro-browser.test.cjs`.
