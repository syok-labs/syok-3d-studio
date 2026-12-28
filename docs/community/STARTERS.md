# Starter models for the community gallery

`starters.json` holds 100 starter subjects. Visitors are beginners who press Remix and say one sentence, so each subject is one friendly object with chunky parts and three ready sentences to try.

## The list

| Category | Subjects | In the first batch |
|---|---|---|
| animals | 17 | 10 |
| vehicles | 17 | 10 |
| people | 16 | 10 |
| toys | 17 | 10 |
| home | 17 | 10 |
| game | 16 | 10 |

The 60 subjects marked `"first": true` are made first. The gallery needs 50 approved starters before it can open, so this leaves room for 10 to fail.

Fields: `id`, `category`, `name` (up to 40 characters), `about` (one sentence, up to 120), `prompt` (for the picture model), `expect` (the parts that must be right, checked by eye and by the judges), `remixIdeas` (three sentences a beginner might say) and `picture` (the record below, empty until a picture is made).

## The rights rule

1. Every source picture is made new for Syok from the `prompt`. No picture is taken from the web, from a stock site or from another person's gallery, and none is used as an input image.
2. It is made with an openly licensed image model whose licence allows commercial use.
3. For each starter, record in `picture`: `model` (the exact repository name), `seed` (a number) and `date` (YYYY-MM-DD).
4. Before a model is used, read its official model page again. A licence can change between versions, so the check covers the exact version used.
5. A picture or model that looks like a known character, brand or real person is thrown away, whatever the licence says. A model licence gives no rights over other people's trade marks, characters or likeness.

## Licences checked on 28 December 2026

Read from the official Hugging Face model pages.

| Model | Licence named on the page | Page | Notes |
|---|---|---|---|
| Z-Image Turbo | Apache 2.0 (`license: apache-2.0`) | https://huggingface.co/Tongyi-MAI/Z-Image-Turbo | Named in the model card; no separate LICENSE file in the repository. |
| Qwen-Image | Apache 2.0 (`license: apache-2.0`) | https://huggingface.co/Qwen/Qwen-Image | Model card, plus a LICENSE file in the repository. |
| FLUX.1 schnell | Apache 2.0 (`license: apache-2.0`) | https://huggingface.co/black-forest-labs/FLUX.1-schnell | The card says it can be used for commercial purposes and lists uses that are out of scope. Downloading asks for contact details first. |

All three carry Apache 2.0 on that date. Other models from the same families (for example FLUX.1 dev) are under different licences and are not covered by this check.

If a picture is made through a hosted service, that service's own terms apply as well. Read them first.

## Making the pictures

The pictures made so far are in `pictures/<id>.webp`, with their record in `starters.json`. One picture per subject, check it against `expect`, and make it again with a new seed if a part is wrong or missing. Keep only the seed of the picture that was used.
