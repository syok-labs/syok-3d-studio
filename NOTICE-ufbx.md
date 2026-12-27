# Third-party notices — FBX export tests

- `test/fixtures/ufbx/ufbx.c` and `test/fixtures/ufbx/ufbx.h` — [ufbx](https://github.com/ufbx/ufbx) 0.25.0 (commit `29903ab594e6c569e41ec1bf683aff23a5356116`), MIT License, Copyright (c) 2020 Samuli Raivio. Copied unmodified; the licence text is in `test/fixtures/ufbx/LICENSE`.
  - sha256 `ufbx.c`: `fec0fc4fc19b5448bda73107a55ad3a64f84a05db87137f00d1cb06e77216f97`
  - sha256 `ufbx.h`: `8143498efaf5d79b78366e1c5017cf6a43302b0d3f80837d051530571ba9ce65`

What it does: an independent FBX reader, **used only by tests**. `test/feature-fbx.test.cjs` compiles it with gcc (with our small `dump.c`) and checks that files written by `app/mesh3d-fbx.js` are read without an error or a warning. It is not part of the studio and never reaches the browser. It is kept here so that the test does not depend on a download.

The same test also uses the npm package `assimpjs` 0.0.10 (MIT; it contains assimp, BSD 3-Clause), installed by the test workflow and not stored in this repository.
