# Syok 3D Studio

The browser-based 3D modelling code behind [Syok 3D Studio](https://syok-ai.com/syok-3d-studio), part of [Syok AI](https://syok-ai.com).

Open a 3D file (GLB/glTF, OBJ, STL, PLY), edit it, and download it again. Everything runs in your browser on your own device. Nothing is uploaded unless you choose to share or to use an AI step with your own key.

## What is in this repository

- `app/mesh3d.js`: the main 3D Studio screen.
- `app/mesh3d-core.js`: the editing operations (plain code, no browser needed).
- `app/mesh3d-pro.js` and `app/mesh3d-pro-core.js`: the Pro screen and its operations (hole, combine, hollow, print checks and exports).
- `app/mesh3d-astra.js`: the AI assistant step. It uses your own AI key.
- `app/mesh3d-gnm-core.js` and `app/mesh3d-gnm.js`: the **Human head (GNM)** tool: the plain code that turns a GNM head into 3D Studio parts, and its small panel.
- `app/gnm/`: our own copy of Google's GNM Head (a JavaScript port, its data files and the Apache-2.0 licence); see `NOTICE-gnm.md`. `tools/` holds the two one-off Python tools that made the data files.
- `app/vendor/xatlas/`: the xatlas UV-packing engine (xatlas-web 0.1.0, MIT, unchanged; see `NOTICE-xatlas.md`). Used by the repair registry (`app/mesh3d-repair.js`, `app/mesh3d-xatlas.js`). It runs in a Web Worker (`app/mesh3d-xatlas-worker.js`) so the page stays responsive; if no worker can be used it runs on the main thread.
- `app/vendor/autoremesher/`: the AutoRemesher quad-remeshing engine (version 1.2.0, MIT, compiled to WebAssembly; see `NOTICE-autoremesher.md`). `app/mesh3d-autoremesh.js` is the **Tools ▸ Clean quad remesh** feature; `tools/autoremesher/` is the build recipe.
- `app/mesh3d-splitpins.js`: the **Tools ▸ Split for printing** feature (written for this studio, MIT): cuts a part in two with a flat plane using the Manifold engine, adds round pegs on one half and matching holes on the other, and lays the halves out cut-face up for printing.
- `app/mesh3d-gamepack.js`: **Export ▸ Game-ready pack**: one ZIP with four detail levels (LOD0–3, made by the triangle-reduction engine), one convex collision shape (our own quickhull, at most N flat sides) and a `pack.json` with the numbers. Written for this studio; no third-party library.
- `app/mesh3d-lithophane.js`: the **Add ▸ Lithophane (photo to 3D print)** feature: turns a picture into a closed, watertight plate whose thickness follows the picture (bright = thin), flat or gently curved, with an optional frame. The picture stays on your computer.
- `app/mesh3d-svg3d.js`: the **Add ▸ SVG to 3D (logo or shape)** feature. It reads the filled shapes of an .svg picture with its own small reader (nothing is fetched or run; strokes, text, images, gradients' colours and filters are ignored and listed), cleans overlaps, keeps holes, and builds one closed solid with an optional base plate. No third-party library.
- `app/mesh3d-printcost.js`: **Tools ▸ Print cost and time**. A rough range for the material, cost and time of an FDM or resin print of a closed part, with the arithmetic shown in the dialog and the last settings remembered in the browser (no network).
- `app/mesh3d-glbcompress.js`: **Export ▸ Compress GLB (smaller file)**. Makes a much smaller .glb for the web, AR and games, entirely in the browser (KHR_mesh_quantization + EXT_meshopt_compression; Safe 14-bit / Smaller 12-bit / Smallest 10-bit positions). Before any download it shows original and compressed size, percent saved, triangle and point counts and the bits used, and it ALWAYS reads the file back with the meshopt decoder: the biggest point move (mm and % of the model) must stay under the limit shown for the chosen quality, the triangle count must match exactly, and colours/transparency and every picture layer must survive — otherwise there is no Download button. Viewers need a meshopt-capable loader (three.js, Babylon.js, model-viewer). Nothing is uploaded and the model is not changed. Draco was deliberately not added (the npm package ships no licence file; meshopt covers the need).
- `app/vendor/meshopt/`: meshoptimizer 1.3.0 (MIT, Arseny Kapoulkine; encoder and decoder with their WebAssembly inside, unchanged apart from the decoder file's name; see its `LICENSE`). `test/fixtures/meshopt_decoder_reference.mjs` is the project's own plain-JavaScript reference decoder (same MIT licence), used only by the tests as a second, independent decoder.
- `app/mesh3d-maps.js`: **Surface layers** (Look tab). A part can carry a bump (normal), roughness + metal, glow (emissive) and shade in corners (ambient occlusion) picture next to its colour picture, as AI-made GLB files do. They are read from GLB/glTF with their original bytes (only pictures over 2048 pixels, over about 4.5 MB or not PNG/JPEG are made again), shown with a room for metal to reflect, kept through undo, saved projects, Team versions and every edit that keeps the surface (an edit that changes the surface takes them off), and written to GLB, compressed GLB, USDZ, the interactive page and AR. The Look tab shows the full material, colour only, bump only, roughness or metal, lists the picked part's layers with a bump strength slider and remove buttons, and adds a layer from a picture (the part needs a UV map). Honest limits: a part has one UV map, so a layer that uses another UV map or another texture transform than the first picture is left out, and you are told; OBJ, STL, 3MF and PLY cannot hold layers.
- `app/mesh3d-texturelab.js`: **Tools ▸ Texture lab (maps from a picture)**. From one picture it makes a height map, a normal map (Sobel, OpenGL or DirectX green), a roughness map (local contrast) and an AO-like shading map with plain maths, checks whether the picture tiles (edge difference numbers, 2 × 2 preview) and can make it seamless (offset by half plus cross-fade). Each map downloads as PNG on a click, and “Use on this part” puts the normal, roughness or shading map on the selected part as one undoable step (it needs a UV map; the height map is download-only). The picture stays on your computer.
- `app/mesh3d-normalbake.js`: **Tools ▸ Bake normal map (detailed → reduced)**. Pick a detailed part and its reduced copy; for every texel of a 256–2048 square the reduced part's UV triangles are rasterised, a ray is cast along the reduced surface normal (cage offset outside, search distance inside) against the detailed mesh with an own BVH and Möller–Trumbore, and the detailed mesh's smooth normal at the hit is written in the reduced part's tangent space (flat 128,128,255 where nothing is hit; OpenGL or DirectX green; a few pixels of edge padding). Reports hit %, rounding error and time; limits (500k / 100k triangles) are checked first and a Cancel button is honoured between rows. If the reduced part has no UV map it is unwrapped with the existing xatlas path first (one undo step). “Use on this part” puts the map on the reduced part as one undoable step; it also downloads as PNG. Nothing leaves your computer.
- `app/mesh3d-restyle.js`: **Tools ▸ Restyle: blocks, voxels, Voronoi**. Makes a NEW part from the picked one by geometry alone: solid cubes (voxels), flat bricks with optional round studs (blocks), or separate crystal cells from a seed you can see and change (Voronoi, cut out of the part by the vendored Manifold engine). Shows the triangle count, watertight yes/no, size and estimated print volume first; "Use this result" appears only when the surface is watertight and under 200,000 triangles; one undo step; the original is kept or replaced by a checkbox. Runs on this computer, nothing is uploaded.
- `app/mesh3d-explodedview.js`: **Export ▸ Interactive page options (exploded view, labels)**. The same single .html page as "Interactive web page", plus an exploded-view slider (parts move apart from the model centre, 0–100%, eased, Reset/Esc) and clickable part labels. Part names are set as text only; nothing new is loaded. Without options the page is byte-identical to before.
- `app/mesh3d-multicolor3mf.js`: **Export ▸ Multi-colour 3MF (one part per filament)**. Reduces the surface colours (flat part colours, or the picture of a textured part) to 2 to 8 filament colours with a seeded k-means in CIELAB weighted by triangle area, shows each colour with its share, lets you edit or merge them, optionally smooths colour boundaries by a majority vote (boundary-edge count shown before and after), and downloads a core-spec 3MF with one object per colour. No slicer-specific colour extras; nothing changes in the scene; no network.
- `app/mesh3d-fbx.js`: **Export ▸ FBX (Unity, Unreal, Maya)**. Our own binary FBX 7.4 writer (no Autodesk SDK, no FBX library): one Geometry, Model and Phong Material per part, centimetres with `UnitScaleFactor` 1 so the model has its true size, Y up, smooth normals, picture coordinates, pictures embedded (colour, bump, glow, soft shadow, and the shine picture split into metalness and roughness), and, when the model is rigged, the skeleton (LimbNodes, Skin, Clusters, BindPose) and every movement as its own AnimationStack. Runs in short slices, so a 700,000-triangle part does not freeze the page, and always reads its own file back (VERIFY) before the download button appears. Tested with three independent readers: three.js FBXLoader, ufbx (`test/fixtures/ufbx`, see NOTICE-ufbx.md) and assimp. Honest limits: Unity, Unreal and Maya themselves were not available to test; FBX has no standard metal / roughness, so check the shine after importing. No network.
- `app/mesh3d-usdz.js`: **Export ▸ USDZ (Apple AR Quick Look)**. Writes a `.usdz` (uncompressed zip, every file's data on a 64-byte boundary, first file the `.usda` stage) with one UsdGeom Mesh and one UsdPreviewSurface material per part (diffuse colour, opacity, metallic, roughness, vertex normals, optional picture texture and bump, roughness + metal, glow and shade layers, copied byte for byte), Y-up, metres (the studio's millimetres divided by 1000). Shows parts, triangles, file size and model size in metres, and always reads the finished file back (VERIFY: alignment, checksums, brackets, required metadata, triangle count, bounds) before the download button appears. Honest limit: Apple's Quick Look and Reality Converter were not available to test; checked against the published USDZ/USD rules only. FBX has its own export (`app/mesh3d-fbx.js`). Nothing changes in the scene; no network.
- `app/mesh3d-agenttools.js`: **Tools ▸ AI helper tools (agents)**. Offers the studio's own editing operations to an AI helper in the same browser as MCP-style tools (`window.SyokMesh3DAgent.tools()` / `call(name, args)`, and WebMCP `navigator.modelContext` when the browser has it). The list is derived from the operation registry, so it cannot drift. Arguments are checked against JSON Schemas first; a change is one undo step and a refusal comes back with the studio's own reason; export tools return base64 + SHA-256 and never download; no network, credits, AI features, keys or settings; answers capped at 2 MB, a time limit, one call at a time. Change and export tools are shared over WebMCP only while the user ticks *Allow AI helpers to change the model* (off by default, memory only, a banner while on). See `docs/agent-tools.md`. Test: `test/feature-agenttools.test.cjs`.
- `engine/`: the **Syok 3D engine (based on Microsoft TRELLIS.2)**: photo (or four pictures of a character) to textured GLB on the person's own Modal account. It makes several tries and finishes the one that fits the photo best. Set-up, costs and what is not measured yet: `engine/README.md`; every model and its licence: `engine/THIRD-PARTY.md`. The studio does not call it yet.
- `app/vendor/manifold/`: the Manifold cutting engine (manifold-3d 3.5.5, Apache-2.0, unchanged; see `NOTICE-manifold.md` and its own `LICENSE`).
- `app/mesh3d-motion.js`: **Tools ▸ Movements**. 78 ready-made movements (walk, run, sit, dance, punch, climb …) for a character with a skeleton. Click one to see your own character do it, set speed, on the spot and repeat, and add up to 10 to the model. Each movement is fitted to the character's own rest pose (T-pose, A-pose or arms down) and size, and the feet are put on the floor. GLB files then hold a skeleton, a skin and one animation per movement, the interactive web page plays them, and a saved project keeps its skeleton, pose and movements.
- `app/mesh3d-community.js`: community work inside your own model. Say "add a wooden boat" under **Edit with words**: the best match from the gallery is checked, placed as one undo step, and its maker is credited in the project, in the shared model and in a downloaded GLB.
- `app/mesh3d-words.js`: **Generate ▸ Start with words**. Say what you want, pick one of two free pictures (drawn in your own Syok account, never with a paid key), and turn it into 3D: free with Microsoft's TRELLIS.2 page on Hugging Face and your own free token, or with the Syok 3D engine, which shows its highest price first. The community's weekly theme starts here.
- `app/mesh3d-engine.js`: **Generate ▸ Syok 3D engine**. The panel for our own photo-to-3D engine in [`engine/`](engine/README.md) (based on Microsoft TRELLIS.2, open source), which runs in the person's own Modal account and is reached through their own Syok address (`/v1/mesh/own/*`). Checking and setting up never start a graphics card; a run first shows the most it can cost and starts only on the second press. Test: `test/feature-engine.test.cjs`.
- `app/motions/`: the movement data (0.5 MB, one file per group, loaded only when used), made by `tools/motions/convert.cjs` from Quaternius' Universal Animation Library 1 and 2 (CC0 1.0; see `NOTICE-motions.md`).
- `test/`: the tests for the above.
- `.github/workflows/engine-tests.yml` and `deploy-engine.yml`: the engine's own tests (CPU only), and the deploy a person starts by hand in their own copy.
- `.github/workflows/tests.yml`: runs every test on each pull request and each change to `main`.
- `NOTICE-motions.md`: source and licence of the movement data (CC0 1.0).
- `NOTICE-xatlas.md`: third-party notice for the xatlas UV-packing engine (MIT).
- `NOTICE-autoremesher.md`: third-party notice for the AutoRemesher quad-remeshing engine (MIT).
- `NOTICE-manifold.md`: third-party notice for the Manifold cutting engine (Apache-2.0).
- `NOTICE-gnm.md`: third-party notice for Google's GNM Head (Apache-2.0).

## Community gallery

A gallery of models to look at, open and remix (`app/mesh3d-gallery.js`). A shared model stays in its maker's own cloud storage; the gallery keeps a card with the file's SHA-256 and the browser checks it before a file is opened. Sharing (`app/mesh3d-share.js`) is off until the maker presses Share and ticks the boxes; the shared copy is cleaned of notes, names and picture metadata first, and models from services whose terms forbid it cannot be shared. Three AI judges look at eight pictures of the real file (`app/mesh3d-review.js`), then a person decides. The list of starter subjects and the judges' exam set are in `docs/community` and `tools/community`. Shared models are CC BY 4.0. The gallery's server is not in this repository; until it says the gallery is open, nothing of it is shown.

## Status

This repository is where Syok 3D Studio's code is developed and tested. Every change is tested here first; syok-ai.com only takes 3D Studio files that match this repository's `main` and passed its tests.

`syok-3d-studio/` is the standalone page served at https://syok-ai.com/syok-3d-studio (a Blender-style window layout; sign-in, AI builders and Team use the site's own sign-in through `bridge.js`). The tests of the older embedded view take the app page and shell from the live site at https://syok-ai.com/app/.

## Human head (GNM)

**What it is.** Open **Add ▸ Human head (GNM)** to make a realistic, editable 3D human head. [GNM Head](https://github.com/google/GNM) is a model from Google that describes a head with a few hundred numbers. You pick the look and 3D Studio builds the head and adds it to your model as normal parts (skin, two eyes, upper and lower teeth and gums, tongue) that you can colour, cut, sculpt, measure and export like anything else.

**What you can choose.**

- Gender (a slider from female to male) and ethnicity (White, Asian, Middle Eastern, Black, or a mix of all four).
- **New random face**: picks a face number (the seed) and shows it. The same number always gives the same face, so write it down to get the face back.
- Expression: neutral or one of 20 (happy, surprise, wink, snarl …), with a strength from 0 to 1.5.
- Head turn, tilt and nod, in degrees.
- **Add to scene** adds the head standing on the floor beside your model. One Undo (Ctrl+Z) takes the whole head away.

**Sizes.** GNM works in metres and 3D Studio in millimetres, so every point is multiplied by 1000. A head with its neck comes out about 340 mm tall. It faces the same way as the app's front (+z), with y up.

**The 32 MB download.** The head data is 32 MB (five files, the largest 13.5 MB). Nothing is downloaded when 3D Studio opens. It is fetched only after you press **Load head model** in the panel, from this site's own `app/gnm/` folder (never from another website), and is kept in memory for that visit (your browser's own cache may also keep a copy). If a file cannot be loaded, the panel tells you which one and offers **Try again**.

**How accurate it is.** We use our own JavaScript version of Google's maths and Google's weights, rounded to make them small enough for a browser. Checked against Google's own Python code: our maths gives the same surface to 0.0001 mm, and the rounding of the weights moves the surface by at most 0.17 mm (in the most extreme poses and expressions; usually under 0.1 mm). The tests are in `test/gnm.test.mjs` and `test/golden.json`.

**Licence.** GNM Head is Apache-2.0, Copyright 2026 Google LLC. Our copy is a modified version (a JavaScript port with rounded data); see `NOTICE-gnm.md` and `app/gnm/LICENSE-GNM`. Our own code around it is MIT.

## Running the tests

```sh
npm install --no-save jsdom playwright && npx playwright install chromium
REQUIRE_BROWSER=1 M3_ALL=1 node test/mesh3d-core.test.cjs   # and the other three files in test/
node --test test/gnm.test.mjs                  # the head model against Google's own code (no browser)
node test/mesh3d-gnm-core.test.cjs             # the head tool's plain code (no browser)
REQUIRE_BROWSER=1 node test/mesh3d-gnm-browser.test.cjs   # the head panel in a real browser (needs no live site)
```

## Keys

No keys are stored in this code. The AI steps use keys you enter yourself, kept in your own browser.

## Licence

MIT. See `LICENSE`. Manifold and GNM Head are Apache-2.0 (see the notices).
