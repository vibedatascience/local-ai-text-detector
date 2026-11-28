// aicheck engine: Open Pangram (EditLens RoBERTa-large, int8 ONNX) running inside Chrome.
// Mirrors aicheck.py: clean_text, byte-level BPE, 512-token chunks, score = E[bucket] / 3.
import * as ort from "./lib/ort.wasm.min.mjs";

const MAX_LEN = 512, MIN_WORDS = 75, CUTS = [0.05, 0.30];
const BOILERPLATE = ["Sure", "Here", "Abstract", "Title", "I'm happy to help", "Certainly"];
const url = p => (globalThis.chrome && chrome.runtime && chrome.runtime.getURL ? chrome.runtime.getURL(p) : new URL(p, import.meta.url).href);

let sess = null, vocab = null, ranks = null, EMO = null, emoMax = 1, loading = null;
const bpeCache = new Map();

// ---------- byte-level BPE (RoBERTa / GPT-2) ----------
const BYTE2U = (() => {
  const bs = [];
  for (let i = 33; i <= 126; i++) bs.push(i);
  for (let i = 161; i <= 172; i++) bs.push(i);
  for (let i = 174; i <= 255; i++) bs.push(i);
  const cs = bs.slice(); let n = 0;
  for (let b = 0; b < 256; b++) if (!bs.includes(b)) { bs.push(b); cs.push(256 + n++); }
  const m = new Array(256);
  bs.forEach((b, i) => { m[b] = String.fromCharCode(cs[i]); });
  return m;
})();
const PRE = /'s|'t|'re|'ve|'m|'ll|'d| ?\p{L}+| ?\p{N}+| ?[^\s\p{L}\p{N}]+|\s+(?!\S)|\s+/gu;
const enc8 = new TextEncoder();

function bpe(token) {
  const hit = bpeCache.get(token);
  if (hit) return hit;
  let word = Array.from(token);
  while (word.length > 1) {
    let best = Infinity, at = -1;
    for (let i = 0; i < word.length - 1; i++) {
      const r = ranks.get(word[i] + " " + word[i + 1]);
      if (r !== undefined && r < best) { best = r; at = i; }
    }
    if (at < 0) break;
    const a = word[at], b = word[at + 1], out = [];
    for (let i = 0; i < word.length; i++) {
      if (i < word.length - 1 && word[i] === a && word[i + 1] === b) { out.push(a + b); i++; }
      else out.push(word[i]);
    }
    word = out;
  }
  if (bpeCache.size > 50000) bpeCache.clear();
  bpeCache.set(token, word);
  return word;
}

export function tokenize(text) {
  const ids = [];
  for (const m of text.matchAll(PRE)) {
    const u = Array.from(enc8.encode(m[0]), b => BYTE2U[b]).join("");
    for (const piece of bpe(u)) ids.push(vocab[piece] ?? 3);
  }
  return ids;
}

// ---------- preprocessing (mirrors aicheck.py clean_text) ----------
function demojize(t) {
  if (!/[^\x00-\x7F]/.test(t)) return t;
  let out = "", i = 0;
  const cps = Array.from(t);
  while (i < cps.length) {
    let done = false;
    for (let L = Math.min(emoMax, cps.length - i); L >= 1; L--) {
      const s = cps.slice(i, i + L).join("");
      if (EMO[s] !== undefined) { out += EMO[s]; i += L; done = true; break; }
    }
    if (!done) out += cps[i++];
  }
  return out;
}
export function cleanText(text) {
  text = demojize(text);
  if (text.includes("</think>")) text = text.split("</think>")[1].trim();
  const paras = text.split("\n").filter(p => p.trim());
  if (paras.length) {
    const first = paras[0].replace(/^[^a-zA-Z0-9]*/, "");
    if (BOILERPLATE.some(b => first.startsWith(b)) && paras.length > 1) text = paras.slice(1).join("\n");
  }
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}
export const countWords = t => (t.match(/[\p{L}\p{N}_]+/gu) || []).length;
export function verdict(score, words) {
  return words < MIN_WORDS ? "too short" : score >= CUTS[1] ? "likely AI" : score >= CUTS[0] ? "can't tell" : "likely human";
}

// ---------- model ----------
export async function init(onProgress) {
  if (sess) return;
  if (loading) return loading;
  loading = (async () => {
    const [b, e] = await Promise.all([fetch(url("model/bpe.json")).then(r => r.json()), fetch(url("model/emoji.json")).then(r => r.json())]);
    vocab = b.vocab; ranks = new Map(b.merges.map((m, i) => [m, i]));
    EMO = e; emoMax = Math.max(...Object.keys(e).map(k => Array.from(k).length));
    ort.env.wasm.wasmPaths = url("lib/");
    const hc = (globalThis.navigator && navigator.hardwareConcurrency) || 4;
    ort.env.wasm.numThreads = globalThis.crossOriginIsolated ? Math.max(1, Math.min(8, hc - 1)) : 1;
    sess = await ort.InferenceSession.create(url("model/model_int8.onnx"), { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
  })();
  try { await loading; } finally { loading = null; }
}

async function run(ids) {
  const n = ids.length;
  const feeds = {
    input_ids: new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [1, n]),
    attention_mask: new ort.Tensor("int64", new BigInt64Array(n).fill(1n), [1, n]),
  };
  const out = await sess.run(feeds);
  const lg = Array.from(out[sess.outputNames[0]].data, Number);
  const mx = Math.max(...lg), ex = lg.map(v => Math.exp(v - mx)), s = ex.reduce((a, c) => a + c, 0);
  return ex.map(v => v / s);
}

// whole text, chunked like the tokenizers library (510 tokens + <s> </s> per chunk), length-weighted
let chain = Promise.resolve();
export function score(text) {
  const job = chain.then(async () => {
    await init();
    const body = tokenize(cleanText(text)), per = MAX_LEN - 2;
    const chunks = [];
    for (let i = 0; i < Math.max(body.length, 1); i += per) chunks.push([0, ...body.slice(i, i + per), 2]);
    let num = 0, den = 0;
    for (const c of chunks) {
      const p = await run(c);
      const k = p.length - 1;
      num += c.length * p.reduce((a, v, i) => a + v * i, 0) / k; den += c.length;
    }
    return num / den;
  });
  chain = job.catch(() => {});
  return job;
}

export async function quick(text) {
  if (countWords(text) > 3000) text = text.split(/\s+/).filter(Boolean).slice(0, 3000).join(" ");
  const w = countWords(cleanText(text)), sc = await score(text);
  return { score: Math.round(sc * 1e4) / 1e4, words: w, verdict: verdict(sc, w) };
}

// ---------- sentence ranking (leave-one-out), mirrors aicheck.py sentences() ----------
function segments(text) {
  const paras = text.split(/\n+/).map(p => p.trim()).filter(Boolean);
  const segs = []; let cur = [];
  for (const p of paras) { cur.push(p); if (countWords(cur.join(" ")) >= MIN_WORDS) { segs.push(cur.join("\n")); cur = []; } }
  if (cur.length) { if (segs.length && countWords(cur.join(" ")) < MIN_WORDS) segs[segs.length - 1] += "\n" + cur.join("\n"); else segs.push(cur.join("\n")); }
  return segs;
}
const ABBR = /\b(?:Mr|Mrs|Ms|Dr|St|Jr|Sr|vs|etc|e\.g|i\.e|No|Inc|Ltd|Co|U\.S)\.$/;
function splitSentences(text) {
  const out = [];
  for (const line of text.split("\n").map(l => l.trim()).filter(Boolean)) {
    const parts = line.split(/(?<=[.!?])["')\]]?\s+(?=["'(\[]?[A-Z0-9])/);
    let buf = "";
    for (const p of parts) { buf = buf ? `${buf} ${p}`.trim() : p; if (!ABBR.test(buf)) { out.push(buf); buf = ""; } }
    if (buf) out.push(buf);
  }
  return out;
}
const logit = (s, eps = 1e-4) => Math.log((s + eps) / (1 - s + eps));

export async function sentences(text) {
  if (countWords(text) > 1500) throw new Error("sentence view is limited to 1,500 words");
  const out = []; let para = -1;
  for (const seg of segments(text)) {
    const sents = [], paras = [];
    for (const line of seg.split("\n")) if (line.trim()) { para++; for (const s of splitSentences(line)) { sents.push(s); paras.push(para); } }
    const base = logit(await score(seg));
    for (let i = 0; i < sents.length; i++) {
      const rest = sents.slice(0, i).concat(sents.slice(i + 1)).join(" ");
      out.push({ group: paras[i], text: sents[i], value: rest.trim() ? base - logit(await score(rest)) : 0 });
    }
  }
  const v = out.map(o => o.value), n = v.length;
  const mean = n ? v.reduce((a, c) => a + c, 0) / n : 0;
  const sd = n > 1 ? Math.sqrt(v.reduce((a, c) => a + (c - mean) ** 2, 0) / n) : 0;
  const order = v.map((x, i) => i).sort((a, b) => v[b] - v[a]);
  const rank = {}; order.forEach((j, r) => { rank[j] = r + 1; });
  out.forEach((o, j) => { o.value = Math.round(o.value * 1e4) / 1e4; o.z = sd > 0 ? Math.round((o.value - mean) / sd * 1e3) / 1e3 : 0; o.rank = rank[j]; });
  return { method: "loo", n: out.length, sentences: out };
}
