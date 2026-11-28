// aicheck background: one request at a time to the built-in model (or a server, if set), cached by text hash.
const DEFAULTS = { server: "", password: "", enabled: true, showShort: true, dimAI: false };
const CACHE_MAX = 1500;
let queue = [];
let busy = false;

async function settings() {
  return { ...DEFAULTS, ...(await chrome.storage.local.get(Object.keys(DEFAULTS))) };
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return "h" + (h >>> 0).toString(36) + s.length;
}

async function cacheGet(key) {
  const r = await chrome.storage.local.get("cache");
  return (r.cache || {})[key];
}

async function cachePut(key, val) {
  const r = await chrome.storage.local.get("cache");
  const c = r.cache || {};
  c[key] = { ...val, t: Date.now() };
  const keys = Object.keys(c);
  if (keys.length > CACHE_MAX) {
    keys.sort((a, b) => c[a].t - c[b].t).slice(0, keys.length - CACHE_MAX).forEach(k => delete c[k]);
  }
  await chrome.storage.local.set({ cache: c });
}

let offscreenReady = null;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  if (!offscreenReady) offscreenReady = chrome.offscreen.createDocument({
    url: "offscreen.html", reasons: ["WORKERS"], justification: "Run the AI-text model inside the browser",
  }).finally(() => { offscreenReady = null; });
  await offscreenReady;
}

async function callBuiltin(text, path) {
  await ensureOffscreen();
  const r = await chrome.runtime.sendMessage({ target: "offscreen", op: path === "/sentences" ? "sentences" : "quick", text });
  if (!r) throw new Error("model not loaded, try again");
  if (!r.ok) throw new Error(r.error);
  return r.res;
}

async function callServer(text, path = "/quick") {
  const s = await settings();
  if (!s.server || s.server === "builtin") return callBuiltin(text, path);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 90000);
  let r;
  try {
    r = await fetch(s.server.replace(/\/$/, "") + path, {
      method: "POST",
      headers: s.password ? { "Content-Type": "application/json", "Authorization": "Basic " + btoa("ext:" + s.password) } : { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    throw new Error(/127\.0\.0\.1|localhost/.test(s.server) ? "local server not running (python aicheck.py)" : "server unreachable");
  }
  try {
    if (r.status === 401) throw new Error(s.password ? "wrong password" : "server needs a password");
    if (!r.ok) throw new Error("server " + r.status);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const job = queue.shift();
    try {
      const key = hash(job.text);
      let res = await cacheGet(key);
      if (!res) {
        res = await callServer(job.text);
        await cachePut(key, res);
      }
      job.resolve({ ok: true, ...res });
    } catch (e) {
      job.resolve({ ok: false, error: String(e.message || e) });
    }
  }
  busy = false;
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target === "offscreen") return false;
  if (msg.type === "score") {
    (async () => {
      const cached = await cacheGet(hash(msg.text));
      if (cached) return reply({ ok: true, cached: true, ...cached });
      // newest requests first: what is on screen now matters more than what scrolled past
      queue.unshift({ id: (sender.tab ? sender.tab.id : 0) + ":" + msg.id, text: msg.text, resolve: reply });
      pump();
    })();
    return true;
  }
  if (msg.type === "cancel") {
    const id = (sender.tab ? sender.tab.id : 0) + ":" + msg.id;
    const i = queue.findIndex(j => j.id === id);
    if (i >= 0) { queue[i].resolve({ ok: false, cancelled: true }); queue.splice(i, 1); }
    reply({ ok: true, removed: i >= 0 });
    return false;
  }
  if (msg.type === "sentences") {
    (async () => {
      const key = "s" + hash(msg.text);
      try {
        let res = await cacheGet(key);
        if (!res) { res = await callServer(msg.text, "/sentences"); await cachePut(key, res); }
        reply({ ok: true, ...res });
      } catch (e) { reply({ ok: false, error: String(e.message || e) }); }
    })();
    return true;
  }
  if (msg.type === "test") {
    callServer("This is a short connection test from the aicheck extension.").then(
      r => reply({ ok: true, ...r }), e => reply({ ok: false, error: String(e.message || e) }));
    return true;
  }
  if (msg.type === "clearCache") {
    chrome.storage.local.remove("cache").then(() => reply({ ok: true }));
    return true;
  }
});
