# Training our own adapter

The engine already has the place for it: put `loras/<name>.safetensors` and `loras/<name>.json` on the `syok-3d-models` volume and send `adapter=<name>` (and `adapter_strength`, 0 to 2) with a job. The JSON must name the licence and the training data, or the engine refuses the file:

```json
{"licence": "own", "data": "412 CC0 models from Poly Haven, list in data.csv"}
```

A LoRA adapter is a small add-on file that nudges the big model without changing it. **Nothing has been trained yet.** This is the plan.

## 1. What to train, and what to leave alone

The first target is the **512 shape stage** (`img2shape_512`): it decides the form, it is one 1.3-billion-parameter network, and it takes 4 steps. Second, only if step 5 says yes: the 1024 shape stage. Leave the structure stage alone: Voyager's card reports that their 4-step version of it lost about 0.7 CLIP points and that 34,000 more samples did not repair it.

Pick one weakness and train for that. Suggested first one: **toys, figures and printable characters**, because that is what the studio's users print. The benchmark must show the weakness before any money is spent.

## 2. Data we may use

| Source | Licence (checked 27 Dec 2026) | Size | Use |
|---|---|---|---|
| Poly Haven models | CC0 | 522 models | Yes, first. Its live API asks for a named user agent; the files themselves are CC0. |
| Objaverse, only objects marked CC0 | CC0 1.0 per object | about 3,500 | Yes. Filter by each object's own licence field, and look at a sample: people upload things that are not theirs. |
| Our own procedural shapes (`tests/shapes.py` style) | ours | unlimited | Yes, but at most a quarter of the set: they look artificial. Never the benchmark's seeds. |
| Amazon Berkeley Objects | CC BY 4.0 | 7,953 models | Second round. Needs a credit line wherever the adapter is offered. |
| Objaverse marked CC BY 4.0 | CC BY 4.0 per object | about 721,000 | Second round, with a credits file naming every author. |

Not allowed: anything NC, ND or SA, files made by Tripo, Meshy or Hyper3D (their terms, and it would teach us their mistakes), and users' jobs (they are deleted after 24 hours and stay theirs).

Keep a `data.csv` with source, address, licence and sha256 of every model. Split **by object** before anything else: 90 % training, 10 % held out. Near-copies (same source family) stay on one side.

## 3. Steps

1. **Collect and clean** (CPU): closed meshes, one object, upright, front to +z.
2. **Pictures**: 24 views of each model with random camera, light and background.
3. **Latents**: encode every model with TRELLIS.2's own shape encoder. Microsoft's data tools (`data_toolkit`, MIT) do this, but parts of that repository import nvdiffrast, which we may not use. Render with our `syok3d/raster.py` or another permissive renderer, and run `python -m syok3d.guard` in the training image too.
4. **Teacher targets**: the turbo stage was distilled, so plain fine-tuning would undo its 4-step ability. Two ways: (a) train the adapter on the original 12-step stage and use 12 steps with it, or (b) train on the 4-step segments as Voyager describes (they used 4,756 teacher trajectories). Start with (a): it is simpler and shows whether the data helps at all.
5. **Train**: rank 32, learning rate 1e-4, batch 4 to 8, save every 500 steps. Export with key names like `diffusion_model.img2shape_512.<layer>.lora_A.weight`. ComfyUI maps generic `diffusion_model.*` names; loading a real adapter for this model has not been tried.
6. **Judge** (section 5).

## 4. Hours and money

Modal's prices per second (27 Dec 2026): A100-80GB 0.000747, L40S 0.000553, A10 0.000275, L4 0.000206, which is US$2.69, 1.99, 0.99 and 0.74 an hour. CPU and memory come on top.

Nobody has published the seconds per training step for this adapter, so **measure first and do not trust a table that guesses**:

| Step | Machine | Time | Cost |
|---|---|---|---|
| Timing test: 100 steps, note seconds per step *s* and peak memory | A100-80GB | stop at 20 minutes | at most 0.90 |
| Encode 4,000 models | L40S | budget 4 h | at most 7.96 |
| Training run: hours = steps x *s* / 3600 | A100-80GB | budget 10 h | at most 26.89 |
| Judge 2 engines x 60 pictures x 3 seeds = 360 runs | L40S | 360 x 60 s = 6 h, assumed | about 11.95 |
| **First round** | | | **about US$48, with every step capped** |

Example of the arithmetic: if the timing test shows 3 s per step, 10 hours are 12,000 steps. If it shows 10 s, they are 3,600 steps, and it is worth stopping to think before paying.

## 5. How a held-out test decides

1. 60 pictures: 30 held-out CC0 objects, 15 of our own procedural shapes with new seeds, 15 real photos. Write the list down **before** training. Nobody looks at the results while choosing settings; use a separate 20-object set for that.
2. Make each picture with and without the adapter, with the same 3 seeds and `tries=1` (so that the picker does not hide a difference).
3. Score both with `bench/bench.py` using the DINOv3 features, averaged over the seeds.
4. The adapter is **better** only if the 95 % interval of the paired difference in `score` is above zero **and** `health` and `shape` do not drop by more than 0.01. "About the same" means it is not used.
5. Because our own scorer also picks the tries, add a check it cannot flatter: two people choose blind between the pairs for the 15 real photos. The adapter needs at least 60 % of their choices.
6. Write the result down either way, in the adapter's JSON.
