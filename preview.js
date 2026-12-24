// Offscreen host for the post-game preview (Chrome). The background asks it to analyse one game;
// every request is cancellable, and nothing here writes to storage.
import { browserAPI } from "./browser-compat.js";
import { analyseButtonPreview } from "./lib/preview-analysis.js";
import { createImportRequest } from "./lib/import-request.js";
import { createProfileEngineHost } from "./lib/profile/engine-sample.js";

const jobs = new Map();

browserAPI.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.target !== "button-preview-host") return;
  if (message.type === "cancel") {
    jobs.get(message.id)?.cancel();
    return;
  }
  if (message.type !== "analyse" || typeof message.pgn !== "string") return;
  const request = createImportRequest(undefined, 120000);
  jobs.set(message.id, request);
  analyseButtonPreview(message.pgn, { signal: request.signal }).then(
    (summary) => { try { sendResponse({ ok: true, summary }); } catch { /* the asker is gone */ } },
    (error) => {
      try {
        sendResponse({ ok: false, error: error?.message || "Preview unavailable", code: error?.code || null });
      } catch { /* gone */ }
    },
  ).finally(() => {
    if (jobs.get(message.id) === request) jobs.delete(message.id);
    request.dispose();
  });
  return true;   // keep the channel open for the async answer
});

// ---- Player profile engine host (upstream's, ported 2026-12-22) ------------------------------
// A budgeted depth-8 pass over selected games. The background keeps this document open while a job
// runs (the preview runner's keepOpen) and closes it when idle. An offscreen document only exposes
// chrome.runtime, so storage and cached-PGN access are proxied back to the background.
async function profileData(action, ...args) {
  const response = await browserAPI.runtime.sendMessage({ type: "profileHostData", action, args });
  if (!response?.ok) throw Error(response?.reason || "Profile data unavailable");
  return response.value;
}
const profileHost = createProfileEngineHost({
  store: {
    loadEngine: (...args) => profileData("loadEngine", ...args),
    saveEngine: (...args) => profileData("saveEngine", ...args),
    saveJob: (job) => profileData("saveJob", job),
  },
  loadPgn: (site, row, signal, account) => profileData("loadPgn", site, row, account),
  onBusy: (busy) => { void browserAPI.runtime.sendMessage({ type: "profileEngineBusy", busy }).catch(() => {}); },
});
browserAPI.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== browserAPI.runtime.id || sender.tab || message?.target !== "profile-engine-host") return;
  if (message.action === "start") { profileHost.start(message.job).then(respond, (error) => respond({ ok: false, reason: error?.message })); return true; }
  if (message.action === "cancel") { respond(profileHost.cancel(message.id)); return; }
  respond(profileHost.status());
});
