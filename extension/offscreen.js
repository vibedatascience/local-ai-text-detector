// Runs the model for the extension. Lives in an offscreen document so WASM threads work.
import * as E from "./engine.js";
E.init().catch(() => {}); // warm up as soon as the document opens
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target !== "offscreen") return;
  const job = msg.op === "sentences" ? E.sentences(msg.text) : E.quick(msg.text);
  job.then(r => reply({ ok: true, res: r }), e => reply({ ok: false, error: String((e && e.message) || e) }));
  return true;
});
