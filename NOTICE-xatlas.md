# Third-party notices — 3D Studio UV repacking

- `app/vendor/xatlas/xatlas-web.js` and `app/vendor/xatlas/xatlas-web.wasm` — [xatlas](https://github.com/jpcy/xatlas) compiled to WebAssembly as the npm package `xatlas-web` 0.1.0, MIT License, Copyright (c) 2018-2020 Jonathan Young. Copied unmodified from the npm package; the licence text is in `app/vendor/xatlas/LICENSE`.
  - sha256 `xatlas-web.js`: `e8c12b3fda7faaac846e069749a5562ac25dc1633a41c0d263883dcd8f651552`
  - sha256 `xatlas-web.wasm`: `85ee136cf63a20c836485195dbdc3c86b8a53976af8574f5cb284b79f57f11e6`

What it does: the repair tool "xatlas UV repack" (`app/mesh3d-xatlas.js`) cuts a part into flat pieces and packs them into the texture square. It runs in the browser on the user's own device (WebAssembly); it is fetched from this site only when a repair needs it, and nothing is sent anywhere. The result is kept only when it measurably improves on our own unwrap.

To update: replace the two files with a newer release, update the version and checksums above, and run `node test/feature-xatlas.test.cjs`.
