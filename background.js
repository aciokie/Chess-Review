// background.js — MV3 background (a real service worker on Chrome; Firefox has no MV3 service
// worker support, so it falls back to manifest.json's "background.scripts" and runs this as a
// module background page instead — see browser-compat.js for the chrome/browser API split that
// falls out of that). Handles the keyboard shortcut and the in-page "Free game review" button. The
// toolbar icon itself uses a default_popup (popup.html), so a click ALWAYS opens the anchored popup
// — whether the icon is pinned or tucked in the overflow menu — and the popup runs the analyze flow
// from there. (openPopup() can't anchor a popup for an unpinned action, which is why we don't drive
// the click from here anymore.)

import { analyzeActiveTab, openAnalysisTab, reloadActiveAndAnalyze, loadGameFromTab, isSupportedChessUrl } from "./analyze-flow.js";
import { browserAPI } from "./browser-compat.js";
import { createButtonPreviewService } from "./lib/button-preview-service.js";
import { createPreviewRunner } from "./lib/preview-runner.js";
import { rememberAccount, siteForUrl } from "./lib/identity.js";
import { createProfileEngineHost } from "./lib/profile/engine-sample.js";
import { createProfileStore } from "./lib/profile/store.js";
import { loadProfilePgn } from "./lib/profile/pgn-source.js";
import { decodeProfile } from "./lib/profile/share.js";
import { INTRO_NEW_INSTALL } from "./lib/learning-announcement.js";
import { LANGUAGE_STORAGE_KEY } from "./lib/i18n/languages.js";
import { workspaceMessages } from "./lib/i18n/workspace-messages.js";
import { SITE_LABELS, PREVIEW_LABELS } from "./lib/i18n/site-labels.js";

// The toolbar tooltip follows the interface language (upstream's, ported 2026-12-22): the
// manifest's static title is the English fallback; the popup's picker and the analysis
// page's flag both write the key, and every open context follows via storage.onChanged.
// The string must byte-match the workspace catalog's English source.
const toolbarTitle = "Chess Review — click to analyze this game";
async function localizeToolbar(id) {
  await browserAPI.action?.setTitle?.({ title: workspaceMessages(id)[toolbarTitle] ?? toolbarTitle });
}
browserAPI.storage?.onChanged?.addListener((changes, area) => {
  if (area === "local" && changes[LANGUAGE_STORAGE_KEY]) {
    localizeToolbar(changes[LANGUAGE_STORAGE_KEY].newValue).catch(() => {});
  }
});
browserAPI.runtime.onStartup?.addListener(() => {
  browserAPI.storage.local.get(LANGUAGE_STORAGE_KEY).then(stored => {
    if (stored[LANGUAGE_STORAGE_KEY]) return localizeToolbar(stored[LANGUAGE_STORAGE_KEY]);
  }).catch(() => {});
});

// Only a NEW installation gets the one-time intro tour; updates leave it off (upstream's
// rule). A storage failure here fails closed: the tour simply never shows.
// The toolbar tooltip is re-applied on every reason too: an install or update resets the
// action title to the manifest default, and onStartup only fires on the next browser start —
// without this a saved non-English language would show the English tooltip until then.
browserAPI.runtime.onInstalled.addListener(details => {
  browserAPI.storage.local.get(LANGUAGE_STORAGE_KEY).then(stored => {
    if (stored[LANGUAGE_STORAGE_KEY]) return localizeToolbar(stored[LANGUAGE_STORAGE_KEY]);
  }).catch(() => {});
  if (details?.reason !== "install") return;
  Promise.resolve(browserAPI.storage.local.set({ [INTRO_NEW_INSTALL]: true })).catch(err => {
    console.warn("[Chess Review] new-install marker could not be saved:", err);
  });
});

// Apply any user-customized launch shortcut (overrides manifest.json's static suggested_key).
// Runs once when the service worker starts. Firefox MV3 has no commands API; guard with typeof.
async function applyStoredShortcut() {
  try {
    const { shortcutLaunch } = await browserAPI.storage.local.get("shortcutLaunch");
    if (shortcutLaunch && typeof browserAPI.commands?.update === "function") {
      await browserAPI.commands.update({ name: "analyze-current", shortcut: shortcutLaunch });
    }
  } catch { /* best-effort; manifest fallback still works */ }
}
applyStoredShortcut();

// The post-game preview: a bounded local estimate of a finished game's accuracy and badge tally,
// shown under the in-page review button. It is never review evidence and never touches saved reviews.
// `keepOpen` matters for the Player profile engine job below: it shares the offscreen document, so
// the preview runner must not close it while that job is running.
let profileBusy = false;
const previewRunner = createPreviewRunner(browserAPI, undefined, { keepOpen: () => profileBusy });
const buttonPreviews = createButtonPreviewService({
  api: browserAPI,
  loadGame: loadGameFromTab,
  runPreview: previewRunner,
});

// ---- Player profile engine host (upstream's, ported 2026-12-22) ------------------------------
// A profile job is a budgeted depth-8 pass over selected games. Chrome cannot create Workers from
// a service worker, so the engine runs in the offscreen document (preview.html) — the same document
// the post-game preview uses. Firefox's module background page CAN host workers, so there the host
// is created in place and never touches the document. Both paths answer the same three actions
// (start / cancel / status) so the future profile UI has one message shape to talk to.
// Created on first use: importing this module must not touch storage.
let localProfileHost = null;
function profileHost() {
  if (localProfileHost === null) {
    localProfileHost = browserAPI.offscreen?.createDocument
      ? false
      : createProfileEngineHost({
        store: createProfileStore(browserAPI.storage.local),
        loadPgn: loadProfilePgn,
        onBusy: (busy) => { profileBusy = busy; },
      });
  }
  return localProfileHost;
}
async function profileEngineRequest(msg) {
  const action = msg.action === "start" || msg.action === "cancel" ? msg.action : "status";
  const host = profileHost();
  if (host) return action === "start" ? host.start(msg.job) : action === "cancel" ? host.cancel(msg.id) : host.status();
  if (action === "status" && !profileBusy) return { active: false };
  await previewRunner.ensureDocument?.();
  const send = () => browserAPI.runtime.sendMessage({ target: "profile-engine-host", action, job: msg.job, id: msg.id });
  try {
    return await send();
  } catch (error) {
    // createDocument() resolves when the document EXISTS, not when its scripts have registered
    // their listener — a job started in that gap fails with a transport error, not a host answer.
    // Retry once after a beat, but only for that class: an answer the host actually gave (even an
    // error) must never be sent twice, and a `start` must never run twice.
    const message = String(error?.message || error || "");
    if (!/Receiving end does not exist|message port closed|establish a connection/i.test(message)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 250));
    return send();
  }
}
// The offscreen document only exposes chrome.runtime, so storage and cached-PGN access stays here
// (where the normal profile store also supplies its write locks).
async function profileHostData(msg) {
  const args = Array.isArray(msg.args) ? msg.args : [];
  if (msg.action === "loadPgn") return loadProfilePgn(args[0], args[1], undefined, args[2]);
  if (!["loadEngine", "saveEngine", "saveJob"].includes(msg.action)) throw Error("Unknown profile data request");
  return createProfileStore(browserAPI.storage.local)[msg.action](...args);
}
browserAPI.tabs?.onRemoved?.addListener((tabId) => buttonPreviews.cancel(tabId));
browserAPI.tabs?.onUpdated?.addListener((tabId, change) => {
  // A chess.com SPA rewrites its own URL (pushState/replaceState) with the same document still on
  // screen — often right after a game ends, while the preview is still estimating. Chrome reports that
  // as a URL change with status "loading", and cancelling on it made the card say "The preview stopped
  // before it finished." Only a move to a DIFFERENT game (or a real reload, which reports status
  // "loading" with no URL) ends the lookup.
  if (change.url) {
    if (!buttonPreviews.matchesGame(tabId, change.url)) buttonPreviews.cancel(tabId);
  } else if (change.status === "loading") {
    buttonPreviews.cancel(tabId);
  }
});

// Shared game (from a share link caught by content.js) → open the analysis.
// "Free game review" button injected into the chess.com game-over modal → same flow as the popup.
browserAPI.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // The content scripts' injected button labels follow the interface language (upstream's,
  // ported 2026-12-22): the background owns the catalogs, and ONLY the extension-owned
  // SITE_LABELS + PREVIEW_LABELS are ever sent into the isolated world (the post-game preview
  // card's copy rides the same map, so a language switch repaints the card in place).
  if (msg?.type === "reviewButtonLanguage") {
    if (sender.frameId !== 0 || !sender.tab || !siteForUrl(sender.url || sender.tab.url)) return;
    browserAPI.storage.local.get(LANGUAGE_STORAGE_KEY).then(stored => {
      const translations = workspaceMessages(stored[LANGUAGE_STORAGE_KEY]);
      return Object.fromEntries([...SITE_LABELS, ...PREVIEW_LABELS]
        .filter(label => Object.hasOwn(translations, label))
        .map(label => [label, translations[label]]));
    }).then(sendResponse, () => sendResponse({}));
    return true;
  }
  if (msg?.type === "profileEngine") {
    // Extension pages opened in a tab also have sender.tab. Content scripts share our id, so the
    // page URL is checked before an engine request is accepted.
    if (sender.id !== browserAPI.runtime.id || sender.url?.split(/[?#]/)[0] !== browserAPI.runtime.getURL("analysis.html")) return;
    profileEngineRequest(msg).then(sendResponse, (error) => sendResponse({ ok: false, reason: error?.message || "unavailable" }));
    return true;
  }
  if (msg?.type === "profileHostData") {
    if (sender.id !== browserAPI.runtime.id || sender.tab || sender.url !== browserAPI.runtime.getURL("preview.html")) return;
    profileHostData(msg).then((value) => sendResponse({ ok: true, value }), (error) => sendResponse({ ok: false, reason: error?.message || "Profile data unavailable" }));
    return true;
  }
  if (msg?.type === "profileEngineBusy") {
    if (sender.id !== browserAPI.runtime.id || sender.tab) return;
    profileBusy = !!msg.busy;
    // Once the profile job is done AND no preview is queued, the shared document can go.
    if (!profileBusy && previewRunner.idle?.() && browserAPI.offscreen?.closeDocument) {
      browserAPI.offscreen.closeDocument().catch(() => {});
    }
    return;
  }
  if (msg && (msg.type === "buttonPreview" || msg.type === "cancelButtonPreview")) {
    if (sender.frameId !== 0 || !sender.tab) return;
    if (!isSupportedChessUrl(sender.url || sender.tab.url)) return;
    if (msg.type === "cancelButtonPreview") { buttonPreviews.cancel(sender.tab.id, msg.key); return; }
    // Always answer, even if the lookup itself throws: an unanswered message shows up in the page
    // as an unexplained failure.
    buttonPreviews.get(sender.tab.id, msg.key).then(
      (result) => { try { sendResponse(result); } catch {} },
      (error) => { try { sendResponse({ ok: false, key: msg.key, reason: "unknown", error: error?.message || "Preview unavailable" }); } catch {} },
    );
    return true; // keep the message channel open for the async answer
  }
  // A content script saw who is signed in. Only the site's own top frame may report its account.
  if (msg?.type === "accountSeen") {
    const site = siteForUrl(sender.url || sender.tab?.url);
    if (sender.frameId === 0 && sender.tab && site && site === msg.site) {
      rememberAccount(browserAPI.storage.local, site, msg.name, msg.via).catch(() => {});
    }
    return;
  }
  if (msg?.type === "updateCommandShortcut" && msg.command && msg.shortcut) {
    // The analysis page saved a new launch shortcut; apply it to the registered command.
    (async () => {
      try {
        if (typeof browserAPI.commands?.update === "function") {
          await browserAPI.commands.update({ name: msg.command, shortcut: msg.shortcut });
        }
      } catch {}
    })();
    return;
  }
  if (msg && msg.type === "openShared" && msg.payload && msg.payload.pgn) {
    // A shared link carries the sender's game, never the sender's viewing identity.
    const payload = { ...msg.payload, meta: { ...(msg.payload.meta || {}) } };
    delete payload.meta.perspective;
    delete payload.meta.identitySource;
    openAnalysisTab(payload);
  }
  // A shared player profile link (#p=…): decoded here, never fetched, then shown read-only on the
  // board. The recipient resolves their own identity — the payload carries no viewing perspective.
  if (msg?.type === "openProfile" && typeof msg.encoded === "string") {
    decodeProfile(msg.encoded)
      .then((profile) => openAnalysisTab({ source: "profile", profile }))
      .then(() => { try { sendResponse({ ok: true }); } catch { /* the tab is gone */ } },
        (error) => { stashError(error); try { sendResponse({ ok: false, error: error?.message || "profile" }); } catch { /* gone */ } });
    return true;
  }
  if (msg && msg.type === "freeGameReview") {
    // The review supersedes the preview (and a hidden estimate must never outlive it).
    buttonPreviews.cancel(sender.tab?.id);
    // Reply once the flow finishes so the in-page button can drop its "Opening review" cue
    // immediately (instead of waiting out its 5s hard cap) and report a failure honestly
    // rather than pretending the review opened.
    runAnalyze(stashError, sender.tab?.id).then((result) => { try { sendResponse({ ...result, done: true }); } catch {} });
    return true; // keep the message channel open for the async sendResponse
  }
});

// Keyboard shortcut: the service worker has no UI → on failure, just flash a badge.
browserAPI.commands.onCommand.addListener((command) => {
  if (command === "analyze-current") runAnalyze(showBadgeError);
});

// Returns {ok} or {ok:false, code, error} so the in-page button can name an expected failure
// (e.g. COMPUTER_GAME: a bot page without a usable move list) instead of guessing.
async function runAnalyze(onFail, tabId = null) {
  let username;
  try {
    ({ username } = await browserAPI.storage.local.get("username"));
    await analyzeActiveTab(username, tabId);
  } catch (err) {
    // Only a "can't see the game on the page" failure is worth a reload: the SPA hasn't exposed
    // the finished game yet, or the tab predates the installation and has no content script.
    // Archive/network errors won't be fixed by reloading.
    if (err.code !== "NO_GAME" && !err.needsReload) { onFail(err); return { ok: false, code: err.code, error: err.message }; }
    try {
      await reloadActiveAndAnalyze(username, err.tabId);
    } catch (err2) {
      console.warn("[Chess Analyzer] couldn't analyze active game:", (err2 && err2.message) || err.message);
      onFail(err2 || err); return { ok: false, code: (err2 || err).code, error: (err2 || err).message };
    }
  }
  return { ok: true };
}

// Stash the failure reason so the popup can surface it (with the paste box open) next time it opens.
function stashError(err) {
  try { browserAPI.storage.local.set({ pendingError: (err && err.message) || "" }); } catch {}
}

function showBadgeError() {
  browserAPI.action.setBadgeText({ text: "!" });
  browserAPI.action.setBadgeBackgroundColor({ color: "#c0392b" });
  setTimeout(() => browserAPI.action.setBadgeText({ text: "" }), 4000);
}
