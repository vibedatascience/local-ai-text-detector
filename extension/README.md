# aicheck for LinkedIn (Chrome extension)

Adds a badge to each LinkedIn feed post: likely AI / can't tell / likely human, scored by the model running inside Chrome (onnxruntime-web, in an offscreen document).

Install: download aicheck.zip from the repo Releases, unzip, then chrome://extensions > Developer mode on > Load unpacked > pick the folder. Reload LinkedIn or X. Settings in the popup only matter if you want a separate server instead of the built-in model.

- Likely AI: solid red pill with a 5-step meter. Unclear: outlined pill. Human: small green dot. Under 40 words: hidden (toggle in Settings). Under 75 words: outlined, tentative style.
- Click a badge: card with gauge, how often human/AI texts land there, "Highlight lines" (marks the most AI-sounding sentences inside the post via /sentences) and "Mark as AI slop".
- "AI slop" button next to AI/unclear badges: opens LinkedIn's own post menu and clicks "Seems like AI slop". One post per click; nothing is ever flagged automatically.
- Popup setting "Dim posts that read as likely AI".
- Demo mode (popup): blurs names, profile photos, headlines, @mentions, post images and the popup author list, for screen recordings.
- Posts are scored as they come near the screen, one at a time (about 2 s each), cached by text.
- Popup: share of posts read as likely AI on the page, and the 5 most AI-sounding posts (click to jump).
- Post text stays in Chrome unless you set a server in Settings. Personal, non-commercial use (model license CC BY-NC-SA 4.0).
- Selectors (Nov 2026 LinkedIn): posts `[role="listitem"][componentkey]`, text `[data-testid="expandable-text-box"]`, with fallbacks for the older `.feed-shared-update-v2` layout. If the popup says "No posts found", LinkedIn changed its markup.
