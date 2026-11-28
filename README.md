# local-ai-text-detector

An AI-text detector that runs on your own computer, plus a Chrome extension that puts a badge on every LinkedIn and X (Twitter) post. It uses Open Pangram (`pangram/editlens_roberta-large`, RoBERTa-large). Post text never leaves your machine.

Demo and benchmarks: https://rahulch.site/aicheck/

## Install (Mac, about 10 min once)

1. Accept the model terms on https://huggingface.co/pangram/editlens_roberta-large (auto-approved), then make a read token at https://huggingface.co/settings/tokens.
2. Run:

       git clone https://github.com/vibedatascience/local-ai-text-detector
       cd local-ai-text-detector && bash install.sh

   It asks for the token and downloads about 3 GB (PyTorch and the model weights).
3. Double-click "AI Check" on your Desktop. It serves http://127.0.0.1:7860 (paste text there to check it). Keep the window open while you browse.
4. Chrome: chrome://extensions > Developer mode > Load unpacked > pick the `extension` folder. Reload LinkedIn or X.

Linux or Windows: `pip install -r requirements.txt`, `hf auth login`, then `python aicheck.py`.

Terminal use: `~/.local/bin/aicheck draft.md` or `pbpaste | ~/.local/bin/aicheck -`.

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

## License

The model weights are CC BY-NC-SA 4.0: personal, non-commercial use only. Pangram asks that the model not be used to enforce AI policies at school or work.

This was built with Opus 5.5 and is AI assisted.
