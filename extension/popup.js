const $ = s => document.querySelector(s);
const DEF = { server: "http://127.0.0.1:7860", password: "", enabled: true, showShort: true, dimAI: false, demo: false, demoMedia: true };
const COL = { "likely AI": "#E60023", "can't tell": "#64748b", "likely human": "#0d9488", short: "#cbd5e1", pending: "#e2e8f0", error: "#f59e0b" };
const ORDER = ["likely AI", "can't tell", "likely human", "short", "pending"];
const esc = s => String(s || "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

async function load() {
  const s = { ...DEF, ...(await chrome.storage.local.get(Object.keys(DEF))) };
  $("#server").value = s.server; $("#password").value = s.password;
  $("#enabled").checked = s.enabled; $("#showShort").checked = s.showShort; $("#dimAI").checked = s.dimAI; $("#demo").checked = s.demo; $("#demoMedia").checked = s.demoMedia;
  
}

async function tab() {
  const forced = new URLSearchParams(location.search).get("tab"); // test hook: popup.html?tab=ID
  if (forced) return chrome.tabs.get(+forced);
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  return t;
}

let demo = false;
async function stats() {
  demo = (await chrome.storage.local.get("demo")).demo === true;
  const t = await tab();
  let r = null;
  try { if (t) r = await chrome.tabs.sendMessage(t.id, { type: "stats" }); } catch (e) { r = null; }
  if (!r) {
    const onLi = t && /linkedin\.com|(^|\/\/|\.)x\.com|twitter\.com/.test(t.url || "");
    $("#stats").innerHTML = `<div class="empty">${onLi ? "Reload the tab once after installing." : "Open your LinkedIn or X feed to see scores."}</div>`;
    $("#list").innerHTML = ""; $("#found").textContent = "";
    return;
  }
  $("#found").textContent = r.found + " posts on page";
  const rows = r.rows;
  const cnt = {}; ORDER.forEach(k => cnt[k] = 0);
  rows.forEach(x => { const k = x.status === "done" ? x.verdict : x.status; cnt[k] = (cnt[k] || 0) + 1; });
  const scored = cnt["likely AI"] + cnt["can't tell"] + cnt["likely human"];
  const pct = scored ? Math.round(100 * cnt["likely AI"] / scored) : 0;
  const tot = rows.length || 1;
  $("#stats").innerHTML = rows.length ? `
    <div class="big"><b style="color:#E60023">${pct}%</b><span class="lbl">of scored posts read as likely AI (${cnt["likely AI"]} of ${scored})${rows.filter(x => x.slop).length ? ` · ${rows.filter(x => x.slop).length} marked as slop` : ""}</span></div>
    <div class="stack">${ORDER.concat(["error"]).filter(k => cnt[k]).map(k => `<div title="${k}: ${cnt[k]}" style="width:${100 * cnt[k] / tot}%;background:${COL[k]}"></div>`).join("")}</div>
    <div class="legend lbl">${ORDER.concat(["error"]).filter(k => cnt[k]).map(k => `<span><i class="sq" style="background:${COL[k]}"></i>${k} ${cnt[k]}</span>`).join("")}</div>`
    : r.found ? '<div class="empty">Scroll the feed to start scoring.</div>'
    : '<div class="empty">No posts found. The site may have changed its layout.</div>';
  const top = rows.filter(x => x.status === "done" && x.score != null).sort((a, b) => b.score - a.score).slice(0, 5);
  $("#list").innerHTML = top.length ? '<div class="lbl" style="margin:6px 0 2px">Most AI-sounding on this page</div>' + top.map(x => `
    <div class="row" data-id="${x.id}">
      <div class="sc" style="color:${COL[x.verdict]}">${x.score.toFixed(2)}</div>
      <div><div class="au${demo ? " blur" : ""}">${esc(x.author)}</div><div class="sn">${esc(x.snippet)}</div>
      <div class="bar"><i style="width:${Math.min(100, x.score * 100)}%;background:${COL[x.verdict]}"></i></div></div>
    </div>`).join("") : "";
  document.querySelectorAll(".row").forEach(el => el.onclick = async () => {
    await chrome.tabs.sendMessage(t.id, { type: "scrollTo", id: +el.dataset.id });
  });
}

$("#enabled").onchange = e => chrome.storage.local.set({ enabled: e.target.checked });
$("#showShort").onchange = e => chrome.storage.local.set({ showShort: e.target.checked });
$("#dimAI").onchange = e => chrome.storage.local.set({ dimAI: e.target.checked });
$("#demo").onchange = e => chrome.storage.local.set({ demo: e.target.checked });
$("#demoMedia").onchange = e => chrome.storage.local.set({ demoMedia: e.target.checked });
$("#save").onclick = async () => {
  await chrome.storage.local.set({ server: $("#server").value.trim() || DEF.server, password: $("#password").value });
  $("#msg").textContent = "saved"; $("#msg").style.color = "#0d9488";
};
$("#test").onclick = async () => {
  await chrome.storage.local.set({ server: $("#server").value.trim() || DEF.server, password: $("#password").value });
  $("#msg").textContent = "testing..."; $("#msg").style.color = "#64748b";
  const r = await chrome.runtime.sendMessage({ type: "test" });
  $("#msg").textContent = r.ok ? "connected" : r.error; $("#msg").style.color = r.ok ? "#0d9488" : "#E60023";
};
$("#clear").onclick = async () => { await chrome.runtime.sendMessage({ type: "clearCache" }); $("#msg").textContent = "cache cleared"; };

load(); stats(); setInterval(stats, 1500);
