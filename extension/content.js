// aicheck content script: badges on LinkedIn and X posts, click card, in-post sentence highlights.
(() => {
  const X = /(^|\.)(x|twitter)\.com$/.test(location.hostname);
  const SITE = X ? {
    name: "X",
    posts: ['article[data-testid="tweet"]'],
    text: ['[data-testid="tweetText"]'],
    menuBtn: 'button[data-testid="caret"]',
    menuItem: /not interested in this (post|tweet)/i,
    slopShort: "Not interested", slopDone: "not interested", slopCard: "Not interested in this post",
    slopTitle: "Tell X you're not interested in this post (same as ... menu > Not interested in this post)",
    noOption: "no \"Not interested\" option on this post (only on For you)",
    hideShort: true,
  } : {
    name: "LinkedIn",
    posts: ['[role="listitem"][componentkey]', ".feed-shared-update-v2", '[data-urn^="urn:li:activity"]'],
    text: ['[data-testid="expandable-text-box"]', ".update-components-text", ".feed-shared-inline-show-more-text"],
    menuBtn: 'button[aria-label^="Open control menu"]',
    menuItem: /seems like ai slop/i,
    slopShort: "AI slop", slopDone: "marked", slopCard: "Mark as AI slop",
    slopTitle: "Tell LinkedIn this post seems like AI slop (same as ... menu > Seems like AI slop)",
    noOption: "this post has no AI slop option",
    hideShort: false,
  };
  const POST_SEL = SITE.posts, TEXT_SEL = SITE.text;
  // on X, skip text inside a quoted post (it sits in a nested role=link block)
  const own = (el, b) => !X || !b.closest('div[role="link"]') || !el.contains(b.closest('div[role="link"]'));
  const REACTION = /(likes|loves|celebrates|supports|finds .* (funny|insightful)|is curious about|commented on|reposted|reacted to|follows)\b/i;
  const MIN_FULL = 75, MIN_LOW = 40, CUTS = [0.05, 0.30];
  const EVID = {
    ai: "0.5% of human texts and 64% of AI texts score this high.",
    unclear: "26% of human texts and 30% of AI texts score in this range.",
    human: "73% of human texts and 7% of AI texts score this low.",
  };
  const LABEL = { ai: "AI", unclear: "unclear", human: "human" };
  const state = new Map();
  let opts = { enabled: true, showShort: true, dimAI: false, demo: false, demoMedia: true };
  let card = null, cardFor = null;

  const words = t => (t.match(/\b\w+\b/g) || []).length;
  const textBox = el => { for (const s of TEXT_SEL) for (const b of el.querySelectorAll(s)) if (own(el, b)) return b; return null; };

  function postText(el) {
    let best = "";
    for (const sel of TEXT_SEL) {
      el.querySelectorAll(sel).forEach(b => {
        if (!own(el, b)) return;
        const t = (b.innerText || b.textContent || "").replace(/…\s*(see )?more\s*$/i, "").trim();
        if (words(t) > words(best)) best = t;
      });
      if (best) break;
    }
    return best;
  }

  function author(el) {
    if (X) return ((el.querySelector('[data-testid="User-Name"]') || {}).innerText || "").split("\n")[0].slice(0, 60);
    const lines = (el.innerText || "").split("\n").map(s => s.trim()).filter(Boolean);
    let i = lines[0] === "Feed post" ? 1 : 0;
    if (lines[i] && (REACTION.test(lines[i]) || /^(Suggested|Promoted)$/i.test(lines[i]))) i++;
    return (lines[i] || "").slice(0, 60);
  }

  function findPosts() {
    const out = new Set();
    for (const sel of POST_SEL) document.querySelectorAll(sel).forEach(e => { if (textBox(e)) out.add(e); });
    return [...out].filter(e => ![...out].some(o => o !== e && o.contains(e)));
  }

  const band = s => s >= CUTS[1] ? "ai" : s >= CUTS[0] ? "unclear" : "human";
  const pct = s => Math.round(s * 100);
  // 5-step meter on the calibrated scale: 0-.05 | .05-.15 | .15-.30 | .30-.70 | .70-1
  const STEPS = [0.05, 0.15, 0.30, 0.70, 1.01];
  const level = s => STEPS.findIndex(c => s < c) + 1;
  const meter = (s, cls = "") => `<span class="aic-m ${cls}">${STEPS.map((_, i) => `<i class="${i < level(s) ? "on" : ""}"></i>`).join("")}</span>`;

  function render(el, st) {
    let b = el.querySelector(".aic-badge");
    const box = textBox(el);
    if (!b) {
      b = document.createElement("button");
      b.type = "button";
      b.className = "aic-badge";
      b.addEventListener("click", e => { e.preventDefault(); e.stopPropagation(); openCard(el, b); });
      (box && box.parentElement ? box.parentElement : el).insertBefore(b, box || el.firstChild);
    }
    const kind = st.status === "done" ? (st.words < MIN_LOW ? "short" : band(st.score)) : st.status === "idle" ? "pending" : st.status;
    const low = st.status === "done" && st.words < MIN_FULL && kind !== "short";
    b.dataset.k = kind;
    b.classList.toggle("aic-low", low);
    el.classList.toggle("aic-post-ai", kind === "ai");
    el.classList.toggle("aic-dim", kind === "ai" && opts.dimAI);
    if (kind === "pending") b.innerHTML = `<span class="aic-dot"></span><span class="aic-t">checking</span>`;
    else if (kind === "error") b.innerHTML = `<span class="aic-dot"></span><span class="aic-t">aicheck: ${st.error}</span>`;
    else if (kind === "short") b.innerHTML = `<span class="aic-t">too short</span>`;
    else if (kind === "human") b.innerHTML = `<span class="aic-dot"></span><span class="aic-t">human</span>`;
    else if (kind === "unclear") b.innerHTML = `<span class="aic-t">unclear</span><span class="aic-n">${pct(st.score)}</span>`;
    else b.innerHTML = `<span class="aic-t">AI</span><span class="aic-n">${pct(st.score)}</span>${meter(st.score)}`;
    b.title = kind === "short" ? `${st.words} words: too short to score (needs 40+)` : kind === "pending" ? "aicheck: scoring" : "aicheck: click for details";
    b.hidden = !opts.enabled || (kind === "short" && (!opts.showShort || SITE.hideShort));
    let f = el.querySelector(".aic-slop");
    if ((kind === "ai" || kind === "unclear") && opts.enabled) {
      if (!f) {
        f = document.createElement("button");
        f.type = "button"; f.className = "aic-slop";
        f.addEventListener("click", e => { e.preventDefault(); e.stopPropagation(); markSlop(el, state.get(el)); });
        b.after(f);
      }
      f.dataset.s = st.slop || "";
      f.innerHTML = st.slop === "done" ? `${SLOP_ICON}<span>${SITE.slopDone}</span>` : st.slop === "busy" ? `${SLOP_ICON}<span>...</span>` : `${SLOP_ICON}<span>${SITE.slopShort}</span>`;
      f.title = st.slop === "done" ? `Sent to ${SITE.name}` : st.slop === "error" ? `Could not mark: ${st.slopError}` : SITE.slopTitle;
      f.disabled = st.slop === "done" || st.slop === "busy";
    } else if (f) f.remove();
    if (cardFor === el) fillCard(el, st);
  }

  // ---------- detail card ----------
  function openCard(el, anchor) {
    const st = state.get(el);
    if (!st || st.status !== "done" || st.words < MIN_LOW) return;
    if (!card) {
      card = document.createElement("div");
      card.className = "aic-card";
      document.body.appendChild(card);
      document.addEventListener("click", e => { if (card && !card.contains(e.target) && !e.target.closest(".aic-badge")) closeCard(); }, true);
      document.addEventListener("keydown", e => { if (e.key === "Escape") closeCard(); });
      window.addEventListener("scroll", () => cardFor && place(), { passive: true });
    }
    cardFor = el; card.anchor = anchor;
    fillCard(el, st);
    card.hidden = false;
    place();
  }
  function closeCard() { if (card) card.hidden = true; cardFor = null; }
  function place() {
    const r = card.anchor.getBoundingClientRect(), h = card.offsetHeight;
    const below = r.bottom + 6, above = r.top - h - 6;
    const top = below + h + 8 <= window.innerHeight ? below : above >= 8 ? above : Math.max(8, window.innerHeight - h - 8);
    card.style.top = top + "px";
    card.style.left = Math.min(window.innerWidth - card.offsetWidth - 8, Math.max(8, r.left)) + "px";
  }

  function gauge(s) {
    const W = 248, x = v => 4 + Math.min(v, 1) * (W - 8);
    return `<svg width="${W}" height="30" viewBox="0 0 ${W} 30">
      <rect x="4" y="9" width="${x(CUTS[0]) - 4}" height="8" rx="2" fill="#0d9488" opacity=".55"/>
      <rect x="${x(CUTS[0])}" y="9" width="${x(CUTS[1]) - x(CUTS[0])}" height="8" fill="#94a3b8" opacity=".55"/>
      <rect x="${x(CUTS[1])}" y="9" width="${W - 4 - x(CUTS[1])}" height="8" rx="2" fill="#E60023" opacity=".45"/>
      <rect x="${x(s) - 1.5}" y="4" width="3" height="18" rx="1" fill="#0f172a"/>
      <text x="4" y="29">0</text><text x="${x(CUTS[0]) - 3}" y="29">.05</text><text x="${x(CUTS[1]) - 3}" y="29">.30</text><text x="${W - 4}" y="29" text-anchor="end">1</text></svg>
      <div class="aic-c-key"><span><b style="background:#0d9488;opacity:.6"></b>human</span><span><b style="background:#94a3b8"></b>unclear</span><span><b style="background:#E60023;opacity:.6"></b>AI</span></div>`;
  }

  function fillCard(el, st) {
    const k = band(st.score), low = st.words < MIN_FULL;
    const hl = st.hl || {};
    card.dataset.k = k;
    card.innerHTML = `
      <div class="aic-c-top"><span class="aic-c-big">${pct(st.score)}</span><span class="aic-c-k">${k === "ai" ? "sounds like AI" : k === "unclear" ? "can't tell" : "sounds human"}</span>
        <button class="aic-x" type="button" aria-label="Close">&times;</button></div>
      ${gauge(st.score)}
      <div class="aic-c-ev">${EVID[k]}</div>
      <div class="aic-c-meta">${st.words} words${low ? " · under 75, rough read" : ""}</div>
      <div class="aic-c-act">
        <button class="aic-hl" type="button" ${hl.status === "loading" ? "disabled" : ""}>${
          hl.status === "loading" ? `Finding... ~${Math.max(3, Math.round(st.words / 20))}s` :
          hl.status === "done" ? (hl.on ? "Hide highlights" : "Show highlights") : "Highlight lines"}</button>
        <button class="aic-slopbtn" type="button" ${st.slop === "done" || st.slop === "busy" ? "disabled" : ""}>${SLOP_ICON} ${st.slop === "done" ? "Sent to " + SITE.name : SITE.slopCard}</button>
        ${hl.status === "error" ? `<span class="aic-err">${hl.error}</span>` : ""}
        ${st.slop === "error" ? `<span class="aic-err">${st.slopError}</span>` : ""}
      </div>
      ${hl.status === "done" && hl.on ? (hl.top.length
        ? `<div class="aic-c-leg">${hl.top.map((_, i) => `<i class="h${i + 1}"></i>`).join("")} ${hl.top.length} line${hl.top.length > 1 ? "s" : ""} marked, darker = more AI-sounding</div>`
        : `<div class="aic-c-leg">No single line stands out. The tone is spread evenly.</div>`) : ""}`;
    card.querySelector(".aic-x").onclick = closeCard;
    card.querySelector(".aic-hl").onclick = () => toggleHighlights(el, st);
    card.querySelector(".aic-slopbtn").onclick = () => markSlop(el, st);
  }

  // ---------- in-post sentence highlights (CSS Custom Highlight API, no DOM edits) ----------
  const HL = ["aic-h1", "aic-h2", "aic-h3"].map(n => { const h = new Highlight(); CSS.highlights.set(n, h); return h; });

  function rangeFor(box, sentence) {
    const nodes = [], walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    let full = "";
    while (walker.nextNode()) { nodes.push([walker.currentNode, full.length]); full += walker.currentNode.nodeValue; }
    const pat = sentence.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const m = new RegExp(pat).exec(full);
    if (!m) return null;
    const at = off => { for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i][1] <= off) return [nodes[i][0], off - nodes[i][1]]; };
    const r = new Range();
    const [sn, so] = at(m.index), [en, eo] = at(m.index + m[0].length);
    r.setStart(sn, so); r.setEnd(en, eo);
    return r;
  }

  function paint() {
    HL.forEach(h => h.clear());
    state.forEach((st, el) => {
      if (!st.hl || !st.hl.on || !el.isConnected) return;
      const box = textBox(el);
      st.hl.top.forEach((s, i) => { const r = box && rangeFor(box, s); if (r) HL[i].add(r); });
    });
  }

  function toggleHighlights(el, st) {
    if (st.hl && st.hl.status === "done") { st.hl.on = !st.hl.on; paint(); return fillCard(el, st); }
    st.hl = { status: "loading" };
    fillCard(el, st);
    chrome.runtime.sendMessage({ type: "sentences", text: st.text }, res => {
      if (chrome.runtime.lastError || !res || !res.ok) {
        st.hl = { status: "error", error: (res && res.error) || "extension reloaded, refresh page" };
      } else {
        const ranked = res.sentences.filter(s => s.z > 0.5).sort((a, b) => a.rank - b.rank).slice(0, 3).map(s => s.text);
        st.hl = { status: "done", on: true, top: ranked };
        const box = textBox(el);
        if (box) {
          box.style.webkitLineClamp = "unset"; box.style.display = "block"; box.style.overflow = "visible";
          el.querySelectorAll('[data-testid="expandable-text-button"]').forEach(m => { m.style.display = "none"; });
        }
      }
      paint();
      if (cardFor === el) { fillCard(el, st); place(); }
    });
  }

  // ---------- demo mode: blur names, photos, headlines (for screen recordings) ----------
  const PII_LINKS = 'a[href*="/in/"], a[href*="/company/"], a[href*="/school/"], a[href*="/showcase/"], a[href*="/groups/"]';
  const PII_SKIP = /^(Follow|Following|Promoted|Suggested|Feed post|Like|Comment|Repost|Send|Reply|Load more comments|See more|… more|more|Edited|\d+[smhdwy]|•|likes this|loves this|commented|reposted this)$/i;
  const OURS = ".aic-badge,.aic-card,.aic-slop";
  const grey = el => { const m = getComputedStyle(el).color.match(/\d+/g); if (!m) return false; const [r, g, b] = m.map(Number); return Math.max(r, g, b) - Math.min(r, g, b) < 30 && r > 70 && r < 200; };
  const X_PII = '[data-testid="User-Name"], [data-testid="UserName"], [data-testid="UserCell"] a[role="link"], [data-testid="Tweet-User-Avatar"], [data-testid^="UserAvatar-Container"], [data-testid="SideNav_AccountSwitcher_Button"]';
  function demoApply() {
    document.documentElement.classList.add("aic-demo");
    if (X) {
      document.querySelectorAll(X_PII).forEach(e => { if (!e.closest(OURS)) e.classList.add("aic-pii"); });
      document.querySelectorAll("img").forEach(i => {
        if (i.closest(OURS) || i.classList.contains("aic-pii-img") || i.classList.contains("aic-pii-media")) return;
        const w = i.getBoundingClientRect().width || i.width;
        if (w && w <= 80) i.classList.add("aic-pii-img");
        else if (w && opts.demoMedia && i.closest(POST_SEL.join(","))) i.classList.add("aic-pii-media");
      });
      if (opts.demoMedia) document.querySelectorAll("video").forEach(v => v.classList.add("aic-pii-media"));
      return;
    }
    document.querySelectorAll(PII_LINKS).forEach(a => { if (!a.closest(OURS)) a.classList.add("aic-pii"); });
    document.querySelectorAll("img").forEach(i => {
      if (i.closest(OURS) || i.classList.contains("aic-pii-img") || i.classList.contains("aic-pii-media")) return;
      const w = i.getBoundingClientRect().width || i.width;
      if (!w) return;
      if (w <= 80) i.classList.add("aic-pii-img");
      else if (opts.demoMedia && i.closest(POST_SEL.join(","))) i.classList.add("aic-pii-media");
    });
    if (opts.demoMedia) document.querySelectorAll("video").forEach(v => v.classList.add("aic-pii-media"));
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      const t = n.nodeValue.trim();
      if (!t || t.length < 3 || PII_SKIP.test(t)) continue;
      const el = n.parentElement;
      if (!el || el.classList.contains("aic-pii") || el.closest(".aic-pii")) continue;
      if (el.closest('[data-testid="expandable-text-box"],button,nav,header,[role="menu"],' + OURS)) continue;
      if (parseFloat(getComputedStyle(el).fontSize) > 14 || !grey(el)) continue;
      // only grey text that sits next to a name or photo link (headlines, time lines, profile details)
      let anc = el.parentElement, near = false;
      for (let i = 0; i < 3 && anc && !near; i++, anc = anc.parentElement) {
        if (anc.querySelector(TEXT_SEL.join(","))) break;
        if (anc.querySelector("a.aic-pii")) near = true;
      }
      if (near) el.classList.add("aic-pii");
    }
  }
  function demoClear() {
    document.documentElement.classList.remove("aic-demo");
    document.querySelectorAll(".aic-pii,.aic-pii-img,.aic-pii-media").forEach(e => e.classList.remove("aic-pii", "aic-pii-img", "aic-pii-media"));
  }

  // ---------- the site's own feedback (LinkedIn "Seems like AI slop", X "Not interested"), one post per click ----------
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function markSlop(el, st) {
    if (st.slop === "busy" || st.slop === "done") return;
    st.slop = "busy"; render(el, st);
    const ctl = el.querySelector(SITE.menuBtn);
    try {
      if (!ctl) throw new Error("menu button not found");
      ctl.click();
      let item = null;
      for (let i = 0; i < 25 && !item; i++) {
        await sleep(100);
        item = [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find(m => SITE.menuItem.test(m.innerText || ""));
      }
      if (!item) { (X ? document.querySelector('[data-testid="Dropdown"]') && document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })) : ctl.click()); throw new Error(SITE.noOption); }
      item.click();
      st.slop = "done";
    } catch (e) {
      st.slop = "error"; st.slopError = String(e.message || e);
    }
    if (el.isConnected) render(el, st);
    if (cardFor === el) fillCard(el, st);
  }
  const SLOP_ICON = '<svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 15V2m0 0h8.5l-1.8 3 1.8 3H3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>';

  // ---------- scoring: only posts on screen, cancel when scrolled away, retry on timeout ----------
  let nextId = 1;
  function request(el, st) {
    const id = st.jobId = nextId++;
    st.status = "pending"; render(el, st);
    let done = false;
    const timer = setTimeout(() => {
      if (done) return; done = true;
      st.tries = (st.tries || 0) + 1;
      if (st.tries < 3 && visible.has(el)) request(el, st);
      else { Object.assign(st, { status: "error", error: "timed out" }); render(el, st); }
    }, 60000);
    chrome.runtime.sendMessage({ type: "score", text: st.text, id }, res => {
      if (done || st.jobId !== id) return;
      done = true; clearTimeout(timer);
      if (chrome.runtime.lastError || !res) Object.assign(st, { status: "error", error: "extension reloaded, refresh page" });
      else if (res.cancelled) { st.status = "idle"; }
      else if (!res.ok) Object.assign(st, { status: "error", error: res.error });
      else Object.assign(st, { status: "done", score: res.score });
      render(el, st);
    });
  }

  function onVisible(el) {
    if (!opts.enabled) return;
    let st = state.get(el);
    const text = postText(el), w = words(text);
    if (!st || (st.text !== text && w > words(st.text || ""))) {
      st = { status: "idle", words: w, author: author(el), snippet: text.slice(0, 90), text };
      state.set(el, st);
    }
    if (st.status === "done" || st.status === "pending") return render(el, st);
    if (w < MIN_LOW) { Object.assign(st, { status: "done", score: null }); return render(el, st); }
    request(el, st);
  }
  function onHidden(el) {
    const st = state.get(el);
    if (st && st.status === "pending" && st.jobId) {
      chrome.runtime.sendMessage({ type: "cancel", id: st.jobId }, () => void chrome.runtime.lastError);
    }
  }

  const visible = new Set();
  const io = new IntersectionObserver(entries => {
    entries.forEach(e => {
      if (e.isIntersecting) { visible.add(e.target); onVisible(e.target); }
      else { visible.delete(e.target); onHidden(e.target); }
    });
  }, { rootMargin: "250px 0px" });
  const seen = new WeakSet();
  function scan() {
    findPosts().forEach(p => {
      if (!seen.has(p)) { seen.add(p); io.observe(p); }
      // LinkedIn re-renders posts: put back a badge it removed, rescore if the text changed
      const st = state.get(p);
      if (st && visible.has(p) && (!p.querySelector(".aic-badge") || postText(p) !== st.text)) onVisible(p);
    });
  }
  let pend = false;
  new MutationObserver(() => { if (!pend) { pend = true; setTimeout(() => { pend = false; scan(); if (opts.demo) demoApply(); }, 300); } })
    .observe(document.body, { childList: true, subtree: true });

  chrome.storage.local.get(["enabled", "showShort", "dimAI", "demo", "demoMedia"]).then(s => {
    opts = { enabled: s.enabled !== false, showShort: s.showShort !== false, dimAI: s.dimAI === true, demo: s.demo === true, demoMedia: s.demoMedia !== false };
    if (opts.demo) demoApply();
    scan();
  });
  chrome.storage.onChanged.addListener(ch => {
    if (ch.enabled) opts.enabled = ch.enabled.newValue !== false;
    if (ch.showShort) opts.showShort = ch.showShort.newValue !== false;
    if (ch.dimAI) opts.dimAI = ch.dimAI.newValue === true;
    if (ch.demoMedia) opts.demoMedia = ch.demoMedia.newValue !== false;
    if (ch.demo || ch.demoMedia) { if (ch.demo) opts.demo = ch.demo.newValue === true; demoClear(); if (opts.demo) demoApply(); }
    if (ch.password || ch.server || ch.cache) [...state.entries()].forEach(([el, st]) => {
      if (st.status === "error" || (ch.cache && !ch.cache.newValue)) { el.querySelector(".aic-badge")?.remove(); state.delete(el); seen.delete(el); }
    });
    state.forEach((st, el) => render(el, st));
    visible.forEach(el => onVisible(el));
    scan();
  });

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg.type === "stats") {
      const rows = [];
      state.forEach((st, el) => {
        if (!el.isConnected) return;
        const kind = st.status === "done" ? (st.words < MIN_LOW ? "short" : ({ ai: "likely AI", unclear: "can't tell", human: "likely human" })[band(st.score)]) : st.status;
        rows.push({ slop: st.slop === "done", status: st.status, verdict: kind, score: st.score, words: st.words, author: st.author, snippet: st.snippet, id: rows.length });
      });
      reply({ found: findPosts().length, rows });
    }
    if (msg.type === "scrollTo") {
      let i = 0;
      state.forEach((st, el) => { if (el.isConnected && i++ === msg.id) { el.scrollIntoView({ behavior: "smooth", block: "center" }); el.classList.add("aic-flash"); setTimeout(() => el.classList.remove("aic-flash"), 1600); } });
      reply({ ok: true });
    }
  });
})();
