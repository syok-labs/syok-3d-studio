# Third-party notice: Human head (GNM)

- `app/gnm/gnm.mjs` and the files in `app/gnm/data/` are a derived work of **GNM Head** (v4.0) by Google: <https://github.com/google/GNM> (code) and <https://huggingface.co/google/gnm-v4> (weights, file `v4_0/gnm_head.npz`, sha256 `89bfb586614cf9baf7afbbe552877d6e96ea9d1877117fb8d01ebca0b0a2fc44`). GNM is licensed under the **Apache License 2.0**, Copyright 2026 Google LLC. The licence text is in `app/gnm/LICENSE-GNM`.
- **What we changed** (this is a modified version, not Google's original files):
  - `app/gnm/gnm.mjs` is our own **JavaScript port** of the head model's maths (bind pose from identity and expression, pose correctives, skeleton and linear blend skinning, vertex normals, and the two semantic sampler networks). It is not Google's code copied; it follows `gnm/shape/gnm_common.py`, `gnm_xnp.py` and the semantic sampler of the Google repository.
  - `app/gnm/data/*.bin` and `gnm-head.json` are Google's weights **converted and rounded** for the browser by `tools/convert_gnm.py`: identity basis as int8 (one scale per component), expression and pose-corrective bases as float16 (expression stored sparse), template, joints, skinning weights and decoder networks as float32. Measured against Google's own Python code (`tools/make_golden.py`, `test/golden.json`): the port matches Google's code run on the same rounded weights to 0.0001 mm; the rounding itself moves the surface by at most 0.17 mm (extreme poses and expressions; 0.07 to 0.09 mm for ordinary faces).
- `app/mesh3d-gnm-core.js` and `app/mesh3d-gnm.js` are ours (MIT, like the rest of this repository): they turn GNM's output into 3D Studio parts and draw the panel.
- Google's name and marks are not used to endorse this tool.

What it does: the "Human head" tool (Add ▸ Human head). It runs in the browser on the user's own device. Its 32 MB of data is fetched only when the user presses "Load head model", from this site's own `app/gnm/` folder; nothing is sent anywhere.

To update: re-run `tools/convert_gnm.py` and `tools/make_golden.py` on a newer GNM release (see the instructions at the top of each file), replace the files in `app/gnm/data/`, update the version and checksum above, and run `node --test test/gnm.test.mjs`.
