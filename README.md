# local-ai-text-detector

A Chrome extension that puts an AI-text badge on every LinkedIn and X (Twitter) post. The model (Open Pangram, `pangram/editlens_roberta-large`, RoBERTa-large, int8) runs inside Chrome. No server, no Python, no account. Post text never leaves your computer.

Demo and benchmarks: https://rahulch.site/aicheck/

## Install (2 min)

1. Download `aicheck.zip` (254 MB, includes the model) from [Releases](https://github.com/vibedatascience/local-ai-text-detector/releases/latest) and unzip it.
2. Chrome: `chrome://extensions` > turn on Developer mode > Load unpacked > pick the unzipped folder.
3. Open LinkedIn or X. The first post takes a few seconds while the model loads; after that about 1 s per post.

Chrome uses about 1 GB of memory while the model is loaded.

## What the extension does

- A badge above each post: red "AI 87" pill for likely AI, outlined for can't tell, green dot for likely human. Posts under 40 words are skipped.
- Click a badge for the score, how often human and AI texts score that high, and "Highlight lines" (marks the most AI-sounding sentences in the post).
- An "AI slop" button that opens the post's menu and clicks LinkedIn's own "Seems like AI slop". On X the same button clicks "Not interested in this post" (on the For you timeline). Nothing is sent automatically.
- On X most tweets are under 40 words, so only longer tweets get a badge. Long posts cut off at "Show more" are scored on the visible part.
- Only posts on screen are scored, one at a time (about 1 to 2 s each on an Apple GPU), cached by text.

## Bands

Calibration: 200 human texts (60 Wikipedia from the 2022-03 dump, 60 Project Gutenberg, 80 Pangram test human) vs 44 current Claude texts.

| Score | Verdict | Human texts | AI texts |
|---|---|---|---|
| < 0.05 | likely human | 146/200 (73%) | 3/44 (7%) |
| 0.05 - 0.30 | can't tell | 53/200 (26%) | 13/44 (30%) |
| >= 0.30 | likely AI | 1/200 (0.5%) | 28/44 (64%) |

It measures how much a text sounds like AI, not who wrote it. Plain-style AI text often scores human.

## Optional: run the model as a local server

`aicheck.py` runs the same model with PyTorch (Apple GPU) and serves http://127.0.0.1:7860 with a paste-in checker page. Mac: `bash install.sh` (needs a Hugging Face token with access to the model), then double-click "AI Check" on the Desktop. To point the extension at it, set Server to `http://127.0.0.1:7860` in the popup Settings. Leave Server blank to use the built-in model.

Building from this repo instead of the release: the model file is not in git (357 MB). Put `model_int8.onnx` in `extension/model/` (export it with ONNX dynamic int8 quantization from the Hugging Face checkpoint).

## License

The model weights, and the int8 export in the release zip, are CC BY-NC-SA 4.0 (Pangram Labs): non-commercial use only. See `extension/model/LICENSE.txt`. Pangram asks that the model not be used to enforce AI policies at school or work.

This was built with Opus 5.5 and is AI assisted.
