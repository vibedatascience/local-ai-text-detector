#!/usr/bin/env python3
"""aicheck: local AI-text checker built on Open Pangram (EditLens, RoBERTa-large).

Personal, non-commercial use only (model license: CC BY-NC-SA 4.0).

  python aicheck.py                 open the local web UI at http://127.0.0.1:7860
  AICHECK_SERVER=1 python aicheck.py   hosted mode (Render): 0.0.0.0:$PORT, ONNX int8
                                        backend, HTTP basic auth if AICHECK_PASSWORD set
  python aicheck.py draft.md ...    score files in the terminal
  pbpaste | python aicheck.py -     score the clipboard (macOS)

Scoring
  The model outputs 4 ordinal buckets (human ... AI-generated). Score = expected
  bucket / 3, in [0, 1]. Bands set on a calibration set of 200 human texts
  (60 Wikipedia 2022-03 dump, 60 Project Gutenberg, 80 Pangram test human) and
  44 current Claude texts (encyclopedia, fiction, plain-style notes, chat replies):
    < 0.05 likely human   146/200 human,  3/44 AI
    0.05-0.30 can't tell   53/200 human, 13/44 AI
    >= 0.30 likely AI       1/200 human, 28/44 AI
  AUROC 0.94 overall. Weak spots: AI imitating old prose (0.77), plain-style
  notes (0.93), short chat replies (0.89).
  Text under 75 words is unreliable (the model was trained with min_words=75).
"""

import json
import os
import re
import sys
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import base64
import hmac

import emoji
import numpy as np

CHECKPOINT = os.environ.get("AICHECK_CHECKPOINT", "pangram/editlens_roberta-large")
BASE_MODEL = os.environ.get("AICHECK_BASE_MODEL", "FacebookAI/roberta-large")
SERVER = bool(os.environ.get("AICHECK_SERVER"))
PORT = int(os.environ.get("PORT") or os.environ.get("AICHECK_PORT", "7860"))
BACKEND = os.environ.get("AICHECK_BACKEND", "onnx" if SERVER else "torch")
ONNX_REPO = os.environ.get("AICHECK_ONNX_REPO", "rahulxc/aicheck-editlens-int8")
PASSWORD = os.environ.get("AICHECK_PASSWORD", "")
MAX_LEN = 512
MIN_WORDS = 75
CUTS = (0.05, 0.30)
BOILERPLATE = ["Sure", "Here", "Abstract", "Title", "I'm happy to help", "Certainly"]


# ---------- preprocessing (mirrors EditLens scripts/preprocess.py) ----------
def clean_text(text):
    text = emoji.demojize(text)
    if "</think>" in text:
        text = text.split("</think>")[1].strip()
    paras = [p for p in text.split("\n") if p.strip()]
    if paras:
        first = emoji.replace_emoji(re.sub(r"^[^a-zA-Z0-9]*", "", paras[0]), "")
        if any(first.startswith(b) for b in BOILERPLATE) and len(paras) > 1:
            text = "\n".join(paras[1:])
    return re.sub(r"\s+", " ", text.lower()).strip()


def count_words(text):
    return len(re.findall(r"\b\w+\b", text))


def verdict(score, words):
    if words < MIN_WORDS:
        v = "too short"
    elif score >= CUTS[1]:
        v = "likely AI"
    elif score >= CUTS[0]:
        v = "can't tell"
    else:
        v = "likely human"
    return v


def segments(text):
    """Paragraphs merged forward until each has >= MIN_WORDS words."""
    paras = [p.strip() for p in re.split(r"\n+", text) if p.strip()]
    segs, cur = [], []
    for p in paras:
        cur.append(p)
        if count_words(" ".join(cur)) >= MIN_WORDS:
            segs.append("\n".join(cur))
            cur = []
    if cur:
        if segs and count_words(" ".join(cur)) < MIN_WORDS:
            segs[-1] += "\n" + "\n".join(cur)
        else:
            segs.append("\n".join(cur))
    return segs


_ABBR = re.compile(r"\b(?:Mr|Mrs|Ms|Dr|St|Jr|Sr|vs|etc|e\.g|i\.e|No|Inc|Ltd|Co|U\.S)\.$")


def split_sentences(text):
    """Split on . ! ? followed by space and an uppercase letter, digit or quote; also on newlines."""
    out = []
    for line in [l.strip() for l in text.split("\n") if l.strip()]:
        parts = re.split(r"(?<=[.!?])[\"')\]]?\s+(?=[\"'(\[]?[A-Z0-9])", line)
        buf = ""
        for p in parts:
            buf = f"{buf} {p}".strip() if buf else p
            if not _ABBR.search(buf):
                out.append(buf)
                buf = ""
        if buf:
            out.append(buf)
    return out


def logit(s, eps=1e-4):
    return float(np.log((s + eps) / (1 - s + eps)))


# ---------- model ----------
def _aggregate(probs, weights):
    """probs: (chunks, buckets) softmax; weights: tokens per chunk -> (score, mean probs)."""
    n = probs.shape[1]
    chunk = probs @ np.arange(n) / (n - 1)
    w = np.asarray(weights, dtype=np.float64)
    mean_probs = (probs * w[:, None]).sum(0) / w.sum()
    return float((chunk * w).sum() / w.sum()), [round(float(x), 4) for x in mean_probs]


class _Base:
    def analyze(self, text):
        with self.lock:
            score, probs = self._score(text)
            words = count_words(clean_text(text))
            segs = []
            parts = segments(text)
            if len(parts) > 1:
                for s in parts:
                    ss, _ = self._score(s)
                    sw = count_words(clean_text(s))
                    segs.append({"text": s, "score": round(ss, 4), "words": sw,
                                 "verdict": verdict(ss, sw)})
            else:
                segs.append({"text": text.strip(), "score": round(score, 4), "words": words,
                             "verdict": verdict(score, words)})
        return {"score": round(score, 4), "words": words, "verdict": verdict(score, words),
                "bucket_probs": probs, "cuts": list(CUTS), "segments": segs}

    def segments_ai(self, text, window=75, ranges=True):
        """Pangram-style breakdown: label every sentence human / unclear / AI.

        Windows of >= `window` words slide one sentence at a time; each window is scored once,
        each sentence takes the mean score of the windows covering it. % = share of words.
        """
        sents, paras = [], []
        for pi, line in enumerate([l for l in text.split("\n") if l.strip()]):
            for s in split_sentences(line):
                sents.append(s); paras.append(pi)
        if not sents:
            raise ValueError("no sentences found")
        wc = [count_words(s) for s in sents]
        total = sum(wc)

        def run(win):
            spans = set()
            for i in range(len(sents)):
                j, w = i, 0
                while j < len(sents) and w < win:
                    w += wc[j]; j += 1
                if w < win and i > 0:
                    # tail window too short: extend backwards instead
                    k = i
                    while k > 0 and w < win:
                        k -= 1; w += wc[k]
                    spans.add((k, j))
                else:
                    spans.add((i, j))
            cover = [[] for _ in sents]
            for (i, j) in sorted(spans):
                sc = self._cache.get((i, j))
                if sc is None:
                    sc = self._score(" ".join(sents[i:j]))[0]
                    self._cache[(i, j)] = sc
                for k in range(i, j):
                    cover[k].append(sc)
            return [float(np.mean(c)) for c in cover]

        def label(s):
            return "ai" if s >= CUTS[1] else "unclear" if s >= CUTS[0] else "human"

        def shares(scores):
            out = {"ai": 0, "unclear": 0, "human": 0}
            for s, w in zip(scores, wc):
                out[label(s)] += w
            return {k: round(100 * v / total) for k, v in out.items()}

        with self.lock:
            self._cache = {}
            scores = run(window)
            pct = shares(scores)
            rng = None
            if ranges and total < 150:
                alts = [shares(run(w))["ai"] for w in (max(40, window - 25), window + 25)] + [pct["ai"]]
                rng = [min(alts), max(alts)]
            overall = self._score(text)[0]
            self._cache = {}
        # where the AI words sit (0 = start, 1 = end)
        pos, acc, aiw = 0.0, 0, 0
        for s, w in zip(scores, wc):
            if label(s) == "ai":
                pos += (acc + w / 2) * w; aiw += w
            acc += w
        where = None
        if aiw and 15 <= pct["ai"] <= 85:
            c = pos / aiw / total
            where = "later" if c > 0.6 else "earlier" if c < 0.4 else "spread"
        kind = ("ai" if pct["ai"] >= 85 else "human" if pct["ai"] <= 15 and pct["unclear"] <= 50
                else "mixed")
        return {"words": total, "short": total < 150, "too_short": total < MIN_WORDS // 2,
                "pct": pct, "range": rng, "where": where, "kind": kind, "overall": round(overall, 4),
                "window": window,
                "sentences": [{"text": s, "para": p, "score": round(sc, 4), "label": label(sc), "words": w}
                              for s, p, sc, w in zip(sents, paras, scores, wc)]}

    def sentences(self, text, method="loo"):
        """Rank sentences by how much they push the draft toward AI.

        loo: drop sentence i from its paragraph group, delta = logit(full) - logit(without i).
        window: score sentence i with its neighbours (>= 40 words), logit of that score.
        Values are compared within the draft only (z-score), not against fixed cuts.
        """
        out = []
        with self.lock:
            para = -1
            for seg in segments(text):
                sents, paras = [], []
                for line in seg.split("\n"):
                    if line.strip():
                        para += 1
                        for s in split_sentences(line):
                            sents.append(s); paras.append(para)
                if method == "loo":
                    base = logit(self._score(seg)[0])
                    for i, s in enumerate(sents):
                        rest = " ".join(sents[:i] + sents[i + 1:])
                        v = base - logit(self._score(rest)[0]) if rest.strip() else 0.0
                        out.append({"group": paras[i], "text": s, "value": v})
                else:
                    for i, s in enumerate(sents):
                        lo, hi = i, i + 1
                        while count_words(" ".join(sents[lo:hi])) < 40 and (lo > 0 or hi < len(sents)):
                            lo, hi = max(lo - 1, 0), min(hi + 1, len(sents))
                        out.append({"group": paras[i], "text": s,
                                    "value": logit(self._score(" ".join(sents[lo:hi]))[0])})
        vals = np.array([o["value"] for o in out]) if out else np.zeros(0)
        sd = vals.std() if len(vals) > 1 else 0.0
        order = np.argsort(-vals) if len(vals) else []
        rank = {int(j): r + 1 for r, j in enumerate(order)}
        for j, o in enumerate(out):
            o["value"] = round(float(o["value"]), 4)
            o["z"] = round(float((o["value"] - vals.mean()) / sd), 3) if sd > 0 else 0.0
            o["rank"] = rank[j]
        return {"method": method, "n": len(out), "sentences": out}


class Scorer(_Base):
    """torch backend: full-precision checkpoint, uses Apple MPS / CUDA if present."""

    def __init__(self):
        import torch
        from transformers import AutoModelForSequenceClassification, AutoTokenizer
        self.torch = torch
        self.device = "cuda" if torch.cuda.is_available() else (
            "mps" if torch.backends.mps.is_available() else "cpu")
        self.tok = AutoTokenizer.from_pretrained(BASE_MODEL)
        self.model = AutoModelForSequenceClassification.from_pretrained(CHECKPOINT)
        self.model.eval().to(self.device)
        self.lock = threading.Lock()

    def _score(self, text):
        """Return (score, bucket_probs). Long text is chunked, length-weighted."""
        torch = self.torch
        enc = self.tok(clean_text(text), truncation=True, max_length=MAX_LEN,
                       return_overflowing_tokens=True, padding=True, return_tensors="pt")
        ids, mask = enc["input_ids"].to(self.device), enc["attention_mask"].to(self.device)
        with torch.no_grad():
            logits = self.model(input_ids=ids, attention_mask=mask).logits.float()
        probs = torch.softmax(logits, 1).cpu().double().numpy()
        return _aggregate(probs, mask.sum(1).cpu().numpy())


class OnnxScorer(Scorer):
    """onnx backend: int8 export (corr 0.998 with fp32, 96% same band), ~1 GB RAM."""

    def __init__(self):
        import onnxruntime as ort
        from huggingface_hub import hf_hub_download
        from tokenizers import Tokenizer
        self.device = "cpu (onnx int8)"
        self.tok = Tokenizer.from_file(hf_hub_download(ONNX_REPO, "tokenizer.json"))
        self.tok.enable_truncation(max_length=MAX_LEN)
        so = ort.SessionOptions()
        so.intra_op_num_threads = int(os.environ.get("AICHECK_THREADS", "1"))
        self.sess = ort.InferenceSession(hf_hub_download(ONNX_REPO, "model_int8.onnx"), so,
                                         providers=["CPUExecutionProvider"])
        self.lock = threading.Lock()

    def _score(self, text):
        enc = self.tok.encode(clean_text(text))
        probs, weights = [], []
        for e in [enc] + list(enc.overflowing):
            ids = np.array([e.ids], dtype=np.int64)
            mask = np.array([e.attention_mask], dtype=np.int64)
            lg = self.sess.run(None, {"input_ids": ids, "attention_mask": mask})[0][0].astype(np.float64)
            p = np.exp(lg - lg.max())
            probs.append(p / p.sum())
            weights.append(int(mask.sum()))
        return _aggregate(np.array(probs), weights)

# ---------- web UI ----------
PAGE = r"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>aicheck</title><meta name="viewport" content="width=device-width,initial-scale=1">
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;600&family=IBM+Plex+Sans:wght@400;600&display=swap" rel="stylesheet">
<style>
:root{--ai:#E60023;--mid:#64748b;--hu:#0d9488;--ink:#0f172a;--rule:#e2e8f0}
*{box-sizing:border-box}body{margin:0;padding:8px 10px;font:13px/1.45 'IBM Plex Sans',system-ui,sans-serif;color:var(--ink);background:#fff}
.wrap{display:grid;grid-template-columns:minmax(320px,1fr) minmax(320px,1.3fr);gap:10px;max-width:1600px;height:calc(100vh - 16px)}
textarea{width:100%;height:calc(100% - 30px);border:1px solid var(--rule);padding:6px;font:13px/1.45 'IBM Plex Sans',sans-serif;resize:none;outline:none}
textarea:focus{border-color:#94a3b8}
.bar{display:flex;gap:8px;align-items:center;height:26px}
button{font:600 12px 'IBM Plex Mono',monospace;border:1px solid var(--ink);background:var(--ink);color:#fff;padding:3px 10px;cursor:pointer}
button.ghost{background:#fff;color:var(--ink)}
.lbl{font:10px 'IBM Plex Mono',monospace;color:var(--mid);text-transform:uppercase;letter-spacing:.04em}
#out{overflow:auto;border-left:1px solid var(--rule);padding-left:10px}
.head{display:flex;align-items:baseline;gap:10px;margin:2px 0 4px}
.big{font:600 34px/1 'IBM Plex Mono',monospace}.vd{font:600 15px 'IBM Plex Mono',monospace;text-transform:uppercase}
svg text{font:10px 'IBM Plex Mono',monospace;fill:#64748b}
.seg{padding:4px 64px 4px 6px;margin:0 0 2px;border-left:4px solid;white-space:pre-wrap;position:relative}
.seg .s{position:absolute;right:4px;top:2px;font:600 10px 'IBM Plex Mono',monospace}
.probs{display:flex;height:14px;margin:4px 0 2px;border:1px solid var(--rule)}
.probs div{height:100%}
#hist{font:11px 'IBM Plex Mono',monospace;margin-top:6px;border-top:1px solid var(--rule)}
#hist div{display:flex;gap:8px;padding:1px 0;cursor:pointer;border-bottom:1px solid #f1f5f9}
#hist div:hover{background:#f8fafc}
.dot{display:inline-block;width:8px;height:8px;margin-top:4px}
button.alt{background:#E60023;border-color:#E60023}
#sv{line-height:1.6;margin-top:4px}#sv p{margin:0 0 6px}
#sv span{padding:1px 0;border-radius:2px}#sv b{font:600 9px 'IBM Plex Mono',monospace;color:#fff;background:#E60023;padding:0 3px;margin-right:3px;vertical-align:1px}
</style></head><body>
<div class="wrap">
 <div>
  <div class="bar"><button id="go">Check (Cmd+Enter)</button><button class="alt" id="sen">AI-sounding lines</button><button class="ghost" id="clr">Clear</button><span class="lbl" id="wc">0 words</span><span class="lbl" id="st"></span></div>
  <textarea id="t" placeholder="Paste text. 75+ words."></textarea>
 </div>
 <div id="out"><div class="lbl">Open Pangram / EditLens roberta-large. Personal, non-commercial use.</div><div id="res"></div><div id="hist"></div></div>
</div>
<script>
const $=s=>document.querySelector(s), CUT=[0.05,0.30], MAXS=1;
const HEX={'likely AI':'#E60023',"can't tell":'#64748b','likely human':'#0d9488','too short':'#cbd5e1'};
const EVID={'likely human':'73% of human texts, 7% of AI texts score here',"can't tell":'26% of human texts, 30% of AI texts score here','likely AI':'0.5% of human texts, 64% of AI texts score here','too short':'under 75 words: not reliable'};
const col=v=>HEX[v]||'#cbd5e1';
const tint=v=>({'likely AI':'rgba(230,0,35,.09)',"can't tell":'rgba(100,116,139,.10)','likely human':'rgba(13,148,136,.07)'}[v]||'#f8fafc');
const esc=s=>s.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
const wc=()=>{const n=($('#t').value.match(/\b\w+\b/g)||[]).length;$('#wc').textContent=n+' words'+(n<75?' (need 75)':'')};
$('#t').addEventListener('input',wc);
let hist=[];try{hist=JSON.parse(localStorage.getItem('aicheck_hist')||'[]')}catch(e){}
function gauge(score){
 const W=Math.max($('#res').clientWidth,300),x=s=>8+Math.min(s,MAXS)/MAXS*(W-16);
 return `<svg width="${W}" height="34">
 <rect x="8" y="8" width="${x(CUT[0])-8}" height="10" fill="#0d9488" opacity=".35"/>
 <rect x="${x(CUT[0])}" y="8" width="${x(CUT[1])-x(CUT[0])}" height="10" fill="#64748b" opacity=".3"/>
 <rect x="${x(CUT[1])}" y="8" width="${W-8-x(CUT[1])}" height="10" fill="#E60023" opacity=".25"/>
 <line x1="${x(score)}" x2="${x(score)}" y1="2" y2="24" stroke="#0f172a" stroke-width="3"/>
 <text x="8" y="32">0</text><text x="${x(CUT[0])+3}" y="32">.05 can't tell</text><text x="${x(CUT[1])+3}" y="32">.30 likely AI</text>
 <text x="${W-14}" y="32">1</text></svg>`}
function strip(segs){
 if(segs.length<2)return'';const W=Math.max($('#res').clientWidth,300),H=46,bw=(W-16)/segs.length,y=s=>H-12-Math.min(s,MAXS)/MAXS*(H-16);
 return `<div class="lbl">By paragraph group</div><svg width="${W}" height="${H}">
 <line x1="8" x2="${W-8}" y1="${y(CUT[1])}" y2="${y(CUT[1])}" stroke="#f08a8a" stroke-dasharray="3 3" stroke-width="1"/>
 ${segs.map((s,i)=>`<rect x="${8+i*bw+1}" y="${y(s.score)}" width="${Math.max(bw-2,1)}" height="${H-12-y(s.score)}" fill="${col(s.verdict)}"><title>${s.score.toFixed(3)}</title></rect><text x="${8+i*bw+bw/2-4}" y="${H-1}">${i+1}</text>`).join('')}</svg>`}
function render(r){
 const p=r.bucket_probs,pc=['#0d9488','#5eead4','#fca5a5','#E60023'];
 $('#res').innerHTML=`<div class="head"><span class="big">${r.score.toFixed(3)}</span><span class="vd" style="color:${col(r.verdict)}">${r.verdict}</span><span class="lbl">${r.words} words, ${r.segments.length} group${r.segments.length>1?'s':''}</span></div>
 <div class="lbl" style="text-transform:none">${EVID[r.verdict]||''}</div>
 ${gauge(r.score)}
 <div class="lbl">Bucket probs: human / light AI / moderate AI / AI</div>
 <div class="probs">${p.map((v,i)=>`<div style="width:${v*100}%;background:${pc[i]}" title="${(v*100).toFixed(1)}%"></div>`).join('')}</div>
 ${strip(r.segments)}
 ${r.segments.map((s,i)=>`<div class="seg" style="border-color:${col(s.verdict)};background:${tint(s.verdict)}"><span class="s" style="color:${col(s.verdict)}">${i+1} &middot; ${s.score.toFixed(3)}</span>${esc(s.text)}</div>`).join('')}`}
function drawHist(){
 $('#hist').innerHTML=hist.length?'<div class="lbl" style="cursor:default">Recent (this browser only)</div>'+hist.map((h,i)=>`<div data-i="${i}"><span class="dot" style="background:${col(h.r.verdict)}"></span><span>${h.r.score.toFixed(3)}</span><span style="color:#64748b">${esc(h.t.slice(0,90))}</span></div>`).join(''):'';
 document.querySelectorAll('#hist div[data-i]').forEach(d=>d.onclick=()=>{const h=hist[+d.dataset.i];$('#t').value=h.t;wc();render(h.r)})}
async function go(){
 const t=$('#t').value;if(!t.trim())return;$('#st').textContent='scoring...';
 try{const r=await(await fetch('/score',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:t})})).json();
  if(r.error)throw new Error(r.error);render(r);hist=[{t,r},...hist.filter(h=>h.t!==t)].slice(0,15);
  try{localStorage.setItem('aicheck_hist',JSON.stringify(hist))}catch(e){};drawHist();$('#st').textContent=''}
 catch(e){$('#st').textContent='error: '+e.message}}
async function sen(){
 const t=$('#t').value;if(!t.trim())return;const n=(t.match(/\b\w+\b/g)||[]).length;
 $('#st').textContent='ranking sentences... about '+Math.max(2,Math.round(n/25))+'s';
 try{const r=await(await fetch('/sentences',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:t})})).json();
  if(r.error)throw new Error(r.error);
  const S=r.sentences,groups=[...new Set(S.map(s=>s.group))];
  const bg=z=>z<=0.5?'transparent':`rgba(230,0,35,${Math.min(0.08+0.14*(z-0.5),0.45).toFixed(2)})`;
  $('#res').innerHTML=`<div class="head"><span class="vd" style="color:#E60023">AI-sounding lines</span><span class="lbl">${S.length} sentences, ranked within this draft</span></div>
  <div class="lbl" style="text-transform:none">Darker = removing it lowers the AI score more. Numbers = top 3. Test: planted AI line in top 3 for 67% of drafts (random 27%).</div>
  <div id="sv">${groups.map(g=>'<p>'+S.filter(s=>s.group===g).map(s=>`<span style="background:${bg(s.z)}" title="rank ${s.rank} of ${S.length}, z ${s.z}">${s.rank<=3&&s.z>0.5?'<b>'+s.rank+'</b>':''}${esc(s.text)}</span>`).join(' ')+'</p>').join('')}</div>`;
  $('#st').textContent=''}
 catch(e){$('#st').textContent='error: '+e.message}}
$('#sen').onclick=sen;
$('#go').onclick=go;$('#clr').onclick=()=>{$('#t').value='';wc();$('#res').innerHTML=''};
$('#t').addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key==='Enter')go()});
drawHist();
</script></body></html>"""


def serve(scorer):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _send(self, code, body, ctype):
            data = body.encode() if isinstance(body, str) else body
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def _authed(self):
            if not PASSWORD:
                return True
            h = self.headers.get("Authorization", "")
            if h.startswith("Basic "):
                try:
                    pw = base64.b64decode(h[6:]).decode().split(":", 1)[1]
                    if hmac.compare_digest(pw, PASSWORD):
                        return True
                except Exception:  # noqa: BLE001
                    pass
            self.send_response(401)
            self.send_header("WWW-Authenticate", 'Basic realm="aicheck"')
            self.send_header("Content-Length", "0")
            self.end_headers()
            return False

        def do_GET(self):
            if self.path == "/healthz":
                return self._send(200, "ok", "text/plain")
            if self._authed():
                self._send(200, PAGE, "text/html; charset=utf-8")

        def do_POST(self):
            if not self._authed():
                return
            if self.path not in ("/score", "/sentences", "/quick"):
                return self._send(404, "{}", "application/json")
            try:
                n = int(self.headers.get("Content-Length", 0))
                text = json.loads(self.rfile.read(n) or b"{}").get("text", "")
                if not text.strip():
                    raise ValueError("empty text")
                if self.path == "/quick":
                    if count_words(text) > 3000:
                        text = " ".join(text.split()[:3000])
                    w = count_words(clean_text(text))
                    with scorer.lock:
                        sc = scorer._score(text)[0]
                    res = {"score": round(sc, 4), "words": w, "verdict": verdict(sc, w)}
                elif self.path == "/sentences":
                    if count_words(text) > 1500:
                        raise ValueError("sentence view is limited to 1,500 words")
                    res = scorer.sentences(text)
                else:
                    res = scorer.analyze(text)
                self._send(200, json.dumps(res), "application/json")
            except Exception as e:  # noqa: BLE001
                self._send(400, json.dumps({"error": str(e)}), "application/json")

    host = "0.0.0.0" if SERVER else "127.0.0.1"
    url = f"http://127.0.0.1:{PORT}"
    print(f"aicheck running on {host}:{PORT}  (Ctrl+C to stop)", flush=True)
    if not SERVER and not os.environ.get("AICHECK_NO_BROWSER"):
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    ThreadingHTTPServer((host, PORT), H).serve_forever()


def cli(paths, scorer):
    for p in paths:
        text = sys.stdin.read() if p == "-" else open(p, encoding="utf-8", errors="replace").read()
        r = scorer.analyze(text)
        print(f"{r['score']:.4f}  {r['verdict']:<11} {r['words']:>5}w  {p}")
        if len(r["segments"]) > 1:
            for i, s in enumerate(r["segments"], 1):
                print(f"   {i:>2}. {s['score']:.4f}  {s['verdict']:<11} {s['text'][:60]!r}")


if __name__ == "__main__":
    print(f"loading {BACKEND} backend ...", file=sys.stderr, flush=True)
    sc = OnnxScorer() if BACKEND == "onnx" else Scorer()
    print(f"device: {sc.device}", file=sys.stderr)
    cli(sys.argv[1:], sc) if len(sys.argv) > 1 else serve(sc)
