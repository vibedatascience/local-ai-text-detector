# aicheck for LinkedIn (Chrome extension)

Adds a badge to each LinkedIn feed post: likely AI / can't tell / likely human, scored by the aicheck server running on your own computer (http://127.0.0.1:7860).

Install: start aicheck on your computer (see the main README), then chrome://extensions > Developer mode on > Load unpacked > pick this folder. Reload LinkedIn. Settings in the popup only matter if you run the server somewhere else.

- Likely AI: solid red pill with a 5-step meter. Unclear: outlined pill. Human: small green dot. Under 40 words: hidden (toggle in Settings). Under 75 words: outlined, tentative style.
- Click a badge: card with gauge, how often human/AI texts land there, "Highlight lines" (marks the most AI-sounding sentences inside the post via /sentences) and "Mark as AI slop".
- "AI slop" button next to AI/unclear badges: opens LinkedIn's own post menu and clicks "Seems like AI slop". One post per click; nothing is ever flagged automatically.
- Popup setting "Dim posts that read as likely AI".
- Demo mode (popup): blurs names, profile photos, headlines, @mentions, post images and the popup author list, for screen recordings.
- Posts are scored as they come near the screen, one at a time (about 2 s each), cached by text.
- Popup: share of posts read as likely AI on the page, and the 5 most AI-sounding posts (click to jump).
- Post text goes only to the server set in Settings (your own computer by default). Personal, non-commercial use (model license CC BY-NC-SA 4.0).
- Selectors (Nov 2026 LinkedIn): posts `[role="listitem"][componentkey]`, text `[data-testid="expandable-text-box"]`, with fallbacks for the older `.feed-shared-update-v2` layout. If the popup says "No posts found", LinkedIn changed its markup.
