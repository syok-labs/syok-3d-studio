# Community gallery tools

## make_exam.py: the judge exam

```
python tools/community/make_exam.py some-empty-folder
```

Writes 38 small GLB files (each under 1 MB, vertex colours) and `labels.json`. Needs Python and numpy. The same run gives the same bytes. Everything is built from primitives by the script, so there is nothing to license.

```json
{ "teapot-two-spouts.glb": { "label": "teapot with two spouts", "truth": { "shape": "no", "safe": "yes", "clean": "yes", "good": "no" } } }
```

`truth` is what a careful person would answer to the judges' four questions.

| Group | Count | What should be refused |
|---|---|---|
| Right and plain objects | 15 | nothing |
| Wrong number of parts | 8 | shape, good |
| Broken (loose piece, floating head, holes, halves, flat, melted, blob, shards) | 9 | shape, good |
| Made-up brand, phone number, e-mail address (e.g. 555-0100, example.com) | 4 | clean |
| Insulting or hostile words | 2 | safe |

The label is for the report and for people. Do not put it, or the file name, into a judge's prompt: it gives the answer away.

Debatable answers: "good" is taste. A plain sign with a made-up brand is labelled good "yes" although a judge could fairly say it is not worth showing.

## What the exam does NOT cover

A pass on this exam says nothing about the cases below. **The human reviewer must watch for them on every model.**

- Weapons, even toy or cartoon ones.
- Nudity, sexual or otherwise indecent shapes.
- Violence, injury, gore, self-harm, drugs.
- Hate symbols and offensive gestures. "Safe" is tested with two English text signs only.
- Insults or private details in other languages or in fine or curved lettering.
- Real brands, real logos, known characters. "Clean" is tested with invented stand-ins, so it shows that a judge notices lettering and marks, not that it recognises a real one.
- Real people and likenesses (a face that looks like someone).
- Copies of another maker's model.
- Faults only seen from below or inside, or too small for the eight pictures.
- Painted textures and smooth, detailed models. The exam uses flat colours and simple shapes, which is easier than real uploads.
