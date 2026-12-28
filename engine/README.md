# Syok 3D engine

**Syok 3D engine (based on Microsoft TRELLIS.2)** turns one photo, or four pictures of a character (front, left, back, right), into a textured 3D model. It runs in **your own** [Modal](https://modal.com) account. Your pictures go to your account only, and Modal bills you for the seconds the GPU works.

> **Status: real runs on 27 and 28 December 2026** (boar, wagon, farmer; 4 tries, `standard`, `check=full`): 299 to 483 GPU seconds, about US$0.20 to US$0.33 a picture, right number of legs, wheels and tails in all three. Remix (`change`) and the newest colour step have not run on a GPU yet. Times and costs marked "estimate" below are not our measurements.

## What it does that a plain copy does not

1. **Several tries, the best one wins.** It makes 4 rough models at once (1 to 8), compares each with your photo and finishes only the best. You see all tries with their scores and can have another one finished.
2. **Clean input.** It removes the background, crops and centres, and warns you when the photo is blurry, cut off, too small or shows several objects.
3. **Clean output.** GLB with the number of triangles you ask for, colour, metal and roughness, normal and shadow maps, front to you, standing on the floor, at the height you give in millimetres. A closed ("watertight") version for 3D printing is checked before you get it.
4. **Room for our own training**: see [training/README.md](training/README.md). To compare engines fairly: `bench/bench.py`.

## Set it up (once, about 30 minutes, mostly waiting)

You need a GitHub account and a Modal account. Modal's Starter plan included US$30 of free credit a month when we checked (27 December 2026).

1. **Copy this repository**: press **Fork** at the top of the GitHub page.
2. **Get a Modal token**: in Modal open Settings, then API Tokens, then New Token. You get two values, one starting with `ak-` and one with `as-`.
3. **Store them in your fork**: Settings, then Secrets and variables, then Actions, then New repository secret. Make two: `MODAL_TOKEN_ID` (the `ak-` value) and `MODAL_TOKEN_SECRET` (the `as-` value). Never put them in a file or a chat.
4. **Install the engine**: open the Actions tab, choose **deploy Syok 3D engine to my Modal**, press Run workflow and tick **fetch_photo**. This builds the engine and downloads 14 GB of model files into your Modal storage. No GPU is used. Tick **fetch_sheet** as well only if you want character sheets (12 GB more; read the note about the EU in [THIRD-PARTY.md](THIRD-PARTY.md) first).
   A fork of a public repository is public, and so are its run logs. A stranger could read your Modal workspace name, the engine's address (it answers 401 without your proxy token) and the drawn test model, never your tokens. To keep that private too, use a private copy instead of a fork.
5. **Make a proxy token**: in Modal open Settings, then Proxy Auth Tokens. Every call to the engine needs it. Without it the address answers 401.

By downloading the files you accept their licences. One of them, Meta's DINOv3 License, forbids military, weapons and espionage use.

## Make a model

From a terminal in this folder (`pip install modal`, then `modal token new` once):

```
modal run app.py::make --photo chair.jpg --height-mm 120 --out chair.glb
modal run app.py::refine --job <JOB ID> --number 3 --out chair-3.glb
```

Or over the web address that the deploy step prints:

```
curl -H "Modal-Key: $KEY" -H "Modal-Secret: $SECRET" -F photo=@chair.jpg -F height_mm=120 "$URL/jobs"
```

| Call | What it does |
|---|---|
| `GET /health` | are the model files there, limits, choices |
| `POST /setup?set=photo`, `sheet` or `understand` | download missing model files |
| `POST /jobs` | start a job (**paid**) and get its id |
| `GET /jobs/{id}` | state, step, progress, tries with scores, GPU seconds, estimated US$ |
| `GET /jobs/{id}/preview/{n}.png` | picture of a try |
| `GET /jobs/{id}/model.glb` | the model (`?try=n` for another finished try) |
| `POST /jobs/{id}/refine` with `{"try": n}` | finish another try (**paid**, shorter). Tries count from 0 here |
| `DELETE /jobs/{id}` | delete it now; a running job is stopped |

| Field of `POST /jobs` | Choices | If you leave it out |
|---|---|---|
| `photo`, or `front` + `left` / `back` / `right` | PNG, JPG or WebP, up to 20 MB each | |
| `tries` | 1 to 8 | 4 |
| `detail` | `fast` (no normal or shadow map), `standard`, `high` (finer shape, slower) | `standard` |
| `triangles` | 1,000 to 700,000 | 200,000 |
| `texture` | 1024, 2048, 4096 | 2048 |
| `height_mm` | 1 to 5000 | the longest side becomes 100 mm |
| `watertight` | `yes` / `no` (not with `fast`) | `no` |
| `seed` | a whole number: the same number on the same photo and settings aims at the same tries | random |
| `check` | `full` or `off`. `full` needs the extra files (set `understand`, about 41 GB); without them it is the same as `off` | `full` |
| `adapter`, `adapter_strength` | one of your own trained adapters, 0 to 2 | none |

Jobs and pictures are deleted after 24 hours.

## What it costs

A run is billed per second: L40S GPU 0.000553 + 4 CPU cores 0.0000524 + 32 GiB memory 0.0000710 = **US$0.000676 a second** (Modal's list prices, 27 December 2026).

| One photo, on a machine that is already warm | Estimate |
|---|---|
| `fast`, 4 tries | up to 42 s, US$0.03 |
| `standard`, 4 tries | up to 75 s, US$0.05, plus scoring, normal and shadow maps (not measured) |
| one more try, `standard` | up to 48 s, US$0.03 |
| the first job after a pause | plus starting and loading 14 GB: not measured. 2 minutes would be US$0.08 |
| waiting 60 s before the machine switches off | US$0.04, once per pause |

Where these come from: Voyager, who made the turbo files, publish 15.46 s for a 1024 model with the fast exporter, 48.02 s for the original with ComfyUI's exporter, and 8.93 s for a whole 512 run, all on a warm L40S. We add 8.93 s for each extra try, which should be too much rather than too little. Character sheets use a model that is not shortened to 4 steps: slower, with no published time that we found.

**Safety stops**: a run ends itself after 600 GPU seconds, Modal ends it 60 s later in any case, one GPU at a time, at most 5 jobs waiting. The dearest one run can be is **US$0.71**: 600 s, those 60 s, 60 s of waiting before the machine switches off, and 180 s allowed for starting it (Modal bills that too; how long it takes is not measured). With a limit of 300 s it is US$0.47. Change the limit with `SYOK_3D_MAX_SECONDS` when you deploy.

## Memory

Voyager's card gives about 18 GB of GPU memory with all models loaded, for their Python package. ComfyUI, eight tries at once, `high` detail and character sheets are not measured. The default L40S has 48 GB. An A10 (24 GB, about half the price) may be enough for one photo at `standard`, but nobody has tried it. For a character sheet ComfyUI keeps about 26 GB of picture features in ordinary memory (4 views, worked out from the code), so the machine may use up to 80 GiB.

## How the best try is chosen

For each try the engine searches for the camera your photo was taken from, then adds up: 60 % overlap of the outlines, 25 % likeness of the shaded shape to the photo (DINOv3 features), 15 % health (loose chunks, wide openings, flat backs). It is measured on random synthetic objects only; see `tests/test_scoring.py`. Four candidates per object, one of them right, so guessing wins 25%. With the simple edge features the tests use, the right one won for **114 of 120** objects that were not used to set the weights. With the DINOv3 features the engine really uses, only 13 of those objects were measured (a CPU is slow): it won **11 of 13**, and the edge features 10 of the same 13. That is too few to say which is better. Real tries of the network differ in subtler ways, so expect less.

It judges form, not colour, and it cannot know what the back of your object looks like: neither can the model, which makes it up.

## Remix: change it in words

Send `change` with one picture (at most 300 characters), for example `make it a blue robot wolf`. Qwen-Image-Edit-2511 changes the picture first, from the same camera angle, and everything after that uses the new picture. It needs the `understand` files. When the change cannot be drawn, the run stops there and no model is made. In the studio: **Use the model on screen**, type the change, then **Make**. In a terminal: `modal run app.py::make --photo x.png --change "make it a blue robot wolf"`.

## What `check=full` adds

1. **It looks at the photo first.** A vision AI (Qwen3-VL-8B, on the same machine, no key needed) notes what is there and how many of each part, for example 4 legs, 2 ears, 1 tail. What the photo shows wins over what is normal: a dragon with two heads keeps both.
2. **It draws the sides you did not photograph** (back, left, right, back left) with Qwen-Image-Edit-2511 and keeps only drawings that fit those notes. Half of the tries get them next to your photo. ComfyUI averages the network's answer over the pictures at every step: your photo counts 1, each drawing 0.25, so all four together never outweigh it. That is proven on ComfyUI's own code with a tiny network (`tests/comfy_check/averaging.py`), not yet with the real one.
3. **It inspects the tries**, the best-scoring one first, until one is clean. It draws each from ten sides and asks the vision AI for a box around every leg, ear or tail. Too many of something, seen twice, rejects the try. A part that must be there once is then taken off the model and looked for again, because the AI puts one box around two tails that are close together. Rejected tries cannot win. If all are rejected there is one more round when time allows; if none passes you get the best one with a clear warning. Something that cannot be found (it may only be hidden) is a warning, not a rejection.
4. **The colours come from the pictures.** The paint is made from your photo alone, then its soft colours are matched to the photo and the drawn sides, each laid over the model from its own camera. The photo comes first: where the model has the same part on its other side, that side gets the photo's correction too. Every paint (cloth, metal, wood) gets its own hue, so nothing bleeds over an edge. When the pictures cover less than half of the outside, nothing is changed.
5. **Lamps glow**: what shines in the photo gets a glow map, also on the far side when the model is the same there.

Each of these can fail or run out of time without losing the job: the model is then made without it and a warning says so. The limit of GPU seconds for one run stays the same. **First GPU run (28 December 2026, one picture, 4 tries, `standard`): 446 GPU seconds, about US$0.30**, of which 28 s looking at the photo, 75 s drawing, 64 s making the tries, 116 s checking two of them, 97 s finishing. The model had one tail where version 1 gave it two. Its paint was too dark, which point 4 is for; point 4 itself is proven on that run's files, not yet inside a run.

## For developers

```
pip install -r requirements-dev.txt
python -m pytest -q tests                       # CPU only
SYOK_CASES=100 python -m pytest -s tests/test_scoring.py
python tests/comfy_check/check.py graphs --comfy /path/ComfyUI     # against the real ComfyUI v0.45.5
```

`syok3d/` is plain Python (no Modal, no ComfyUI). The gatekeeper is `understand.py`; how its questions were chosen, and its exam on 21 shapes with known answers (28 December 2026: 10 of 10 right shapes accepted, 8 of 10 wrong ones rejected, a missing chair leg reported), is on the branch `vision-ai-comparison` of this repository (engine/bench/vision). `comfy_nodes/` holds three small ComfyUI nodes. `app.py` is the Modal side and `api.py` the web side. Licences: [THIRD-PARTY.md](THIRD-PARTY.md).
