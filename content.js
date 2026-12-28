// content.js — runs on chess.com pages. Reads game IDs, public player information,
// orientation for popup/background requests, with move-list text
// as an explicit fallback. Adds extension-owned review controls to post-game UI.

// Load banner: confirms the content script is actually running on this page.
console.log("[Chess Analyzer] content script active on", location.href);

// A plain content script can't import browser-compat.js, so inline the same fallback: Firefox's
// `browser.*` is Promise-native, Chrome's `chrome.*` only gained Promise support under MV3.
const browserAPI = typeof browser !== "undefined" ? browser : chrome;

// KEEP GAME_ID_RE IN SYNC with the canonical copy in chesscom.js (this file runs as a plain content
// script and can't import the module). The type segment is optional and may be any word, so a bare
// /game/<id>, /game/live|daily/<id>, the review URL (/analysis/game/live/<id>/review), and a future
// new type word all resolve. Matching keys on the numeric id everywhere downstream.
const GAME_ID_RE = /\/game\/(?:([a-z][a-z-]*)\/)?(\d{4,})/i;
function parseGameId(path) {
  const m = String(path).match(GAME_ID_RE);
  return m ? { type: (m[1] || "live").toLowerCase(), id: m[2] } : null;
}

// chess.com's review/analysis URL adds ?flip=true when the board is shown from BLACK's side — i.e.
// when YOU played Black and it sat at the bottom. That's the most reliable read of the user's own
// perspective, so we surface it to the analysis page. Tri-state: true (flip) / false (explicit
// white) / null (no hint — defer to the username match, which defaults to White at the bottom).
// Accepts a few spellings so a slightly different link (flip=1, flip=yes…) still works.
function detectFlip() {
  try {
    const v = (new URL(location.href).searchParams.get("flip") || "").trim().toLowerCase();
    if (/^(true|1|yes|on)$/.test(v)) return true;
    if (/^(false|0|no|off)$/.test(v)) return false;
  } catch {}
  return detectBoardFlip();
}

// Best-effort: the game's moves in SAN order, read from the page's own move list. Chess.com renders
// the main line as `.node.main-line-ply` nodes whose text is the SAN ("Nf3", "exd5", "O-O"); the same
// tree also holds variations, so a plain ".node" sweep would splice those into the game. On finished
// game pages Chess.com may render the move list under different markup, so we try a few selectors.
// We never read bare `.node` — it matches variation nodes too and would splice side lines into the
// game, producing a different (but legal) PGN.
// The SAN text of one move node. Figurine notation draws the piece with a CSS icon instead of a
// letter, so the node's text alone would read "Nf3" as the pawn move "f3".
function moveNodeSan(node) {
  const copy = node.cloneNode(true);
  for (const icon of copy.querySelectorAll("[data-figurine]")) icon.replaceWith(icon.dataset.figurine);
  return (copy.textContent || "").replace(/\s/g, "");
}
function readMoveListText() {
  const selectors = [
    ".node.main-line-ply",          // live game move list (current markup)
    ".main-line-ply",               // without .node class (finished-game markup)
    "[data-ply] .node-highlight-content", // older markup
    ".main-line-row .white-move, .main-line-row .black-move", // specific move nodes
    "wc-simple-move-list .node",    // web-component layout
    ".move-list-component .node",   // component layout
  ];
  const SAN_TOKEN_RE = /^(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?)[+#]?$/;
  for (const sel of selectors) {
    const nodes = document.querySelectorAll(sel);
    if (!nodes.length) continue;
    const tokens = [];
    nodes.forEach((n) => {
      const t = moveNodeSan(n);
      if (t && SAN_TOKEN_RE.test(t)) tokens.push(t);
    });
    if (tokens.length >= 2) return tokens.join(" ");
  }
  return null;
}

// The result the page states for the game ("1-0" / "0-1" / "1/2-1/2"), or "" while it is still
// running. Chess.com prints it in the move list's result row and the .game-result badge. A finished
// game that ends on time (or by other termination with no move-list token) states it in the
// game-over modal ("White Won On Time", "Black Won By Resignation", "Draw"), so read that as a
// fallback — but only when a game-over modal is actually on screen, to avoid false positives
// during active play.
function readGameResult() {
  for (const sel of [".game-result", ".main-line-row.result-row", ".result-row"]) {
    const text = (document.querySelector(sel)?.textContent || "").trim();
    const m = text.match(/\b(1-0|0-1|1\/2-1\/2)\b/);
    if (m) return m[1];
  }
  // Game-over modal present: the game is definitively over, so its wording is safe to read.
  const modal = firstEl(document, CC.modalContext);
  if (!modal) return "";
  const body = modal.textContent || "";
  const mb = body.match(/\b(White|Black)\s+Won\b/i);
  if (mb) return mb[1].toLowerCase() === "white" ? "1-0" : "0-1";
  if (/\bdraw\b/i.test(body) || /\bstalemate\b/i.test(body) || /\bagreed\b/i.test(body)) return "1/2-1/2";
  return "";
}

// ---- Username detection: find whose perspective the board is shown from (POV).
// The bottom player is always the user's perspective — when you play, you sit at
// the bottom; when you view someone else's game via their profile, the board is
// flipped to them (so they sit at the bottom). Falls back to /member/<user> in
// the URL if the bottom player can't be read.
function cleanUsername(text) {
  if (!text) return null;
  // Remove any trailing rating in parentheses ("name (1500)") and whitespace.
  const t = String(text).replace(/\s*\(\d+\)\s*$/, "").trim();
  if (!t) return null;
  // Filter out obvious non-usernames (anonymous/computer). "guest" is intentionally allowed:
  // guest accounts have no public archive, but their names are still valid player labels for
  // seating and for the callback import path (lib/tcn.js).
  if (/^(player|opponent|anonymous|computer|stockfish)$/i.test(t)) return null;
  return t;
}
function usernameFromContainer(root) {
  if (!root) return null;
  // a) Most reliable: a link to the member profile (/member/<user>).
  const link = root.querySelector("a[href*='/member/']");
  const hm = link?.getAttribute("href")?.match(/\/member\/([^/?#]+)/i);
  if (hm) {
    const name = cleanUsername(decodeURIComponent(hm[1]));
    if (name) return name;
  }
  // b) Otherwise the dedicated username element in the container.
  const el = root.querySelector(
    ".user-username-component, .user-tagline-username, [class*='username']"
  );
  return cleanUsername(el?.textContent);
}
function firstUsernameFrom(selectors) {
  for (const sel of selectors) {
    let root;
    try { root = document.querySelector(sel); } catch { continue; }
    const name = usernameFromContainer(root);
    if (name) return name;
  }
  return null;
}
// Collect every username we can read off the page, ordered best → worst as an archive to search:
//   1) bottom player (POV) — when viewing someone else's game their board sits at the bottom, so
//      this is the player whose public archive most likely holds the game,
//   2) top player (the opponent) — a game lives in BOTH players' archives, so this is a strong
//      second bet (and the one that saves us when the POV read is wrong),
//   3) the /member/<user> profile owner, if we're on a profile page.
// The analysis flow tries each in turn, so a wrong/own stored username no longer blocks the lookup.
function detectUsernames() {
  const names = [];
  const add = (n) => { if (n && !names.some((x) => x.toLowerCase() === n.toLowerCase())) names.push(n); };
  add(firstUsernameFrom([".player-component.player-bottom", ".player-bottom", ".board-layout-bottom", "[class*='player-bottom']"]));
  add(firstUsernameFrom([".player-component.player-top", ".player-top", ".board-layout-top", "[class*='player-top']"]));
  const m = location.pathname.match(/\/member\/([^/?#]+)/i);
  if (m) add(cleanUsername(decodeURIComponent(m[1])));
  // Fallback: sweep the page for player-tagline username elements. Covers the newer cc-* layouts
  // (e.g. data-test-element="user-tagline-username") where the player containers above aren't
  // present — without it the bypass falls back to your stored handle and can't find an opponent's
  // game. These selectors target player taglines specifically, so they don't pick up chat/nav links.
  document.querySelectorAll("[data-test-element='user-tagline-username'], .user-username-component, [class*='user-username']")
    .forEach((el) => add(cleanUsername(el.textContent)));
  console.log("[Chess Analyzer] detected usernames (best → worst):", names);
  return names;
}
function detectUsername() {
  return detectUsernames()[0] || null;
}

// ---- Identity: who is signed in, and who sits at the bottom -------------------
// Each read is an ordered list of independent sources. The background combines them with
// recorded game history (lib/identity.js), so a Chess.com markup change falls back gracefully.
// KEEP the name rule in sync with accountName() in lib/identity.js.
function cleanAccount(value) {
  const name = cleanUsername(value) || "";
  return /^[\w-]{2,30}$/.test(name) && !/^(white|black)$/i.test(name) ? name : "";
}
function memberFromHref(href) {
  const m = String(href || "").match(/\/member\/([\w-]{2,30})(?:[/?#]|$)/i);
  return m ? cleanAccount(m[1]) : "";
}
// The JSON object literal starting at text[start] === "{", honouring strings and escapes.
function objectLiteralAt(text, start) {
  let depth = 0, inString = false;
  for (let i = start; i < text.length && i - start < 2e6; i++) {
    const c = text[i];
    if (inString) { if (c === "\\") i++; else if (c === '"') inString = false; continue; }
    if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return "";
}
// Source 1: Chess.com's inline `context = {...}` boot object, which carries the signed-in user.
function accountFromContext() {
  for (const script of document.querySelectorAll("script:not([src])")) {
    const text = script.textContent || "";
    const at = text.search(/\bcontext\s*=\s*\{/);
    if (at < 0) continue;
    try {
      const context = JSON.parse(objectLiteralAt(text, text.indexOf("{", at)));
      for (const user of [context?.user, context?.currentUser, context?.me]) {
        const name = cleanAccount(user?.username || user?.login);
        if (name) return name;
      }
    } catch { /* not plain JSON: try the next source */ }
  }
  return "";
}
// Source 2: the site navigation's own profile link. Never the board, players, chat or page
// content (a profile page has its own <nav> of tabs inside <main> linking to that member), never
// the member whose profile is open, and only when every remaining link agrees on one name.
function accountFromNavigation() {
  const names = new Map();
  const pageOwner = memberFromHref(location.pathname).toLowerCase();
  for (const root of document.querySelectorAll("nav, #sb, [class*='nav-component'], [class*='sidebar-nav'], header")) {
    if (root.closest("main, [role='main'], .board-layout-main, .board-layout-player, .player-component, [class*='chat'], [class*='board-layout-sidebar']")) continue;
    for (const link of root.querySelectorAll("a[href*='/member/']")) {
      const name = memberFromHref(link.getAttribute("href"));
      if (name && name.toLowerCase() !== pageOwner && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
    }
  }
  return names.size === 1 ? [...names.values()][0] : "";
}
let accountCache = null;
function detectAccount() {
  if (accountCache && Date.now() - accountCache.at < 5000) return accountCache.value;
  let value = null;
  // Chess.com marks a signed-out page <html class="user-logged-out">: never read a name there.
  if (!document.documentElement.classList.contains("user-logged-out")) {
    for (const [via, read] of [["context", accountFromContext], ["navigation", accountFromNavigation]]) {
      const name = read();
      if (name) { value = {name, via}; break; }
    }
  }
  accountCache = {at:Date.now(), value};
  return value;
}
// true / false when the page clearly shows either state, null when it can't be told.
function detectSignedIn() {
  const classes = document.documentElement.classList;
  if (classes.contains("user-logged-out")) return false;
  if (detectAccount() || classes.contains("user-logged-in")) return true;
  return null;
}
// The player in the bottom seat as shown on the page. The background cross-checks it against
// the board orientation and the PGN players, so a placeholder or wrong read is discarded.
function detectBottomPlayer() {
  return cleanAccount(firstUsernameFrom([".player-component.player-bottom", ".player-bottom", ".board-layout-bottom", "[class*='player-bottom']"]));
}
// Orientation of the board element itself, ignoring URL hints (true = Black at the bottom).
// Prefer the game's main board over any preview board elsewhere on the page.
function detectBoardFlip() {
  const board = document.querySelector(".board-layout-chessboard wc-chess-board, .board-layout-chessboard chess-board, #board-single, #board-play-computer")
    || document.querySelector("wc-chess-board, chess-board");
  return board ? board.classList.contains("flipped") : null;
}
function detectPerspective() {
  const account = detectAccount();
  return {account: account?.name || "", signedIn: detectSignedIn(), bottom: detectBottomPlayer(), boardFlip: detectBoardFlip()};
}
// Report the signed-in account once per page so the extension still knows you if this markup
// changes later. Retried once because the navigation can render after document_idle.
let accountReported = false, accountWarned = false;
function reportAccount() {
  if (accountReported) return;
  accountCache = null;
  const account = detectAccount();
  if (!account) {
    if (detectSignedIn() && !accountWarned) {
      accountWarned = true;
      console.warn("[Chess Review] Chess.com shows a signed-in user but the username couldn't be read — update detectAccount() in content.js. Game history still identifies you.");
    }
    return;
  }
  accountReported = true;
  try { Promise.resolve(browserAPI.runtime.sendMessage({type:"accountSeen", site:"chesscom", name:account.name, via:account.via})).catch(() => {}); } catch {}
}
reportAccount();
setTimeout(reportAccount, 3000);

// ---- Country detection: chess.com tags each player's nationality only as a CSS class on the
// player block, e.g. <div class="cc-country-flag-component country-2 ...">  (country-2 = USA).
// There is no country name or ISO code in the DOM — just that opaque numeric id — so we scrape the
// id and let the analysis page resolve it to a flag (flags.js, built from flag_map.csv). We pair
// each flag element with the username in its own player block, then return a { usernameLower: id }
// map so the flow can attach the right country to white/black after the API tells us who's who.
// If a player has no flag element (country hidden / not set), they simply won't appear here and the
// avatar keeps its username-initial fallback. Lichess exposes no country, so its content script
// never reports any — that side is unchanged.
function countryIdFromClass(el) {
  if (!el) return null;
  // chess.com tags nationality two different ways depending on the surface: a numeric id on
  // archive/history pages (country-2) and an ISO/pseudo CODE on live game pages (country-us,
  // country-dk, country-xe). Accept either — digits OR a 2-3 letter code. The leading (?:^|\s)
  // and trailing (?:\s|$) keep us off the sibling `cc-country-flag-component`/`...-small` tokens
  // (their "country" is hyphen-prefixed, and "flag"/"small" fail the boundary). flags.js resolves
  // whichever token shape we return.
  const m = (el.className || "").match(/(?:^|\s)country-([a-z]{2,3}|\d+)(?:\s|$)/i);
  return m ? m[1] : null;
}
function detectCountries() {
  const out = {}; // usernameLower -> chess.com country id (string)
  // The flag lives inside the same player block as the username (cc-user-block-component /
  // player-tagline). Selector list is ordered current-markup-first, with looser [class*=] entries
  // as fallbacks if chess.com renames a class — same defensive style as the username/button lookups.
  const flags = document.querySelectorAll(
    ".cc-country-flag-component, [class*='cc-country-flag'], [class*='country-flag']"
  );
  flags.forEach((flag) => {
    const id = countryIdFromClass(flag);
    if (!id) return;
    const block = flag.closest(
      ".cc-user-block-component, .player-tagline, .player-component, [class*='user-block'], [class*='player-tagline']"
    ) || flag.parentElement;
    const name = usernameFromContainer(block);
    if (name) out[name.toLowerCase()] = id;
  });
  console.log("[Chess Analyzer] detected countries:", out);
  return out;
}

// ---- Share link: a chess.com URL with #gambit=<base64 PGN+meta>. If we see
// such a fragment, the same analysis opens directly (works on any PC with the add-on).
function b64decode(b64) {
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
function handleShareFragment() {
  const m = location.hash.match(/[#&]gambit=([^&]+)/);
  if (!m) return;
  try {
    const payload = JSON.parse(b64decode(decodeURIComponent(m[1])));
    if (!payload || !payload.pgn) return;
    // clear the fragment so a reload doesn't open it again
    history.replaceState(null, "", location.pathname + location.search);
    browserAPI.runtime.sendMessage({ type: "openShared", payload });
  } catch (e) {
    console.warn("[Chess Analyzer] invalid share link", e);
  }
}
handleShareFragment();
// chess.com is an SPA; check again shortly after in case of a late hash update.
setTimeout(handleShareFragment, 1200);

// ---- Shared player profile: #p=<compressed profile>. Decoded LOCALLY by the background (never
// fetched), then shown read-only on the board. The fragment is only cleared once the background
// confirms, so a failed decode can be retried by reloading.
const profileInFlight = new Set();
async function handleProfileFragment() {
  const m = location.hash.match(/[#&]p=([^&]+)/);
  if (!m || profileInFlight.has(m[1])) return;
  const fragment = location.hash;
  profileInFlight.add(m[1]);
  try {
    const result = await browserAPI.runtime.sendMessage({ type: "openProfile", encoded: m[1] });
    if (result?.ok && location.hash === fragment) history.replaceState(history.state, "", location.pathname + location.search);
  } catch (e) {
    console.warn("[Chess Analyzer] profile link retained; retry by reloading the page", e);
  } finally { profileInFlight.delete(m[1]); }
}
handleProfileFragment();
window.addEventListener("hashchange", handleProfileFragment);

// ---- Inject "Analyze with Chess Review" buttons ----
// Two spots on chess.com use the same button: (1) the game-over modal, and (2) the play-page
// sidebar, each right beneath chess.com's "Game Review" CTA. They share an extension-owned builder;
// only spacing and the insertion point differ. chess.com renders both with Vue (note the
// <!----> v-if anchors) and re-renders them while the tally/coach-speech animate, so a MutationObserver
// re-injects if our button is ever dropped. We never "self-heal" a disabled button (that would run on
// every animation frame and wipe the "Opening review…" cue a frame after a click).
//
// Redundancy: every DOM selector lives in CC below as an ORDERED fallback list — the CURRENT markup is
// first (so today's behaviour is identical), and the looser entries only kick in if chess.com renames
// a class. We anchor on the most durable signal available: the review link's href (locale-proof)
// before its English aria-label or hashed utility classes. And if we detect a game-over / review
// context but can't place the button, we warn once so a future markup change surfaces in the console.
// Whatever happens to the DOM, the toolbar icon and Ctrl+Shift+Y still run the exact same analysis —
// the buttons are only a convenience layer over that.
const FREE_REVIEW_LABEL = "Analyze with Chess Review";
// Upstream's label plumbing (ported 2026-12-22): the preview controller holds the interface
// language's translations of the extension-owned labels (the background sends only those),
// so a language switch repaints every registered label. Without the controller the source
// text is the label, exactly as before.
function setReviewLabel(label, source) {
  const preview = globalThis.ChessReviewButtonPreview;
  if (preview?.setLabel) preview.setLabel(label, source);
  else label.textContent = source;
}

const CC = {
  // Game-over modal.
  modalContainer: [".game-over-modal-shell-buttons", "[class*='modal-shell-buttons']"],
  modalSecondaryRow: [".game-over-secondary-actions-row-component", "[class*='secondary-actions-row']"],
  modalPrimaryCta: ['a[href*="review"]', '[class*="game-over-primary-cta"]', 'a.cc-button-component', 'button.cc-button-component'],
  modalContext: [".game-over-modal-component", "[class*='game-over-modal']"], // "is a game-over modal on screen?"
  // Play-page sidebar.
  sidebarEmphasis: [".game-review-emphasis-content", "[class*='game-review-emphasis']"],
  sidebarReviewButtons: [".game-review-buttons-component", "[class*='game-review-buttons']"],
  // The Game Review CTA inside the sidebar buttons container. href first: durable + locale-proof.
  sidebarCta: ['a[href*="tab=review"]', 'a[aria-label="Game Review"]', "a.cc-button-component", "button.cc-button-component"],
  // Guest games: Chess.com gives guests no Game Review at all, so neither anchor above is ever
  // rendered. The play sidebar itself is always there — our button goes below the move list.
  panelContainer: [".sidebar-content", "#board-layout-sidebar", ".board-layout-sidebar"],
};

// First element matching any selector in the list (ordered most-specific/most-stable → loosest).
function firstEl(root, selectors) {
  for (const sel of selectors) {
    let el = null;
    try { el = root.querySelector(sel); } catch { /* a bad/unsupported selector → try the next */ }
    if (el) return el;
  }
  return null;
}

// One-shot console warning when an expected injection point can't be found (markup likely changed).
const ccWarned = {};
function warnMarkupChanged(key, what) {
  if (ccWarned[key]) return;
  ccWarned[key] = true;
  console.warn(
    `[Chess Analyzer] ${what} but the in-page button couldn't be placed — chess.com markup may have ` +
    `changed. The toolbar icon and Ctrl+Shift+Y still run the review; update the CC selectors in content.js.`
  );
}

function resetFreeReviewButton(btn, label) {
  btn.disabled = false;
  setReviewLabel(label, FREE_REVIEW_LABEL);
  globalThis.ChessReviewButtonPreview?.refresh();
}

// What the post-game preview needs: which game this page shows, and whose side is at the bottom.
// A finished BOT game is keyed under its own prefix ("chesscom:computer:<id>") so a preview never
// collides with a live-game id and the background knows the moves must come from the page.
function reviewPreviewContext() {
  const parsed = parseGameId(location.pathname);
  if (!parsed) return { key: null, flip: detectFlip() };
  const prefix = parsed.type === "computer" ? "chesscom:computer:" : "chesscom:";
  return { key: prefix + parsed.id, flip: detectFlip() };
}

// A game against a bot can finish before Chess.com assigns it a numeric ID.
// Only inspect the main line of a completed score sheet, never a variation,
// suggested line, clock or an unrelated board elsewhere on the page.
function computerScoreSheet(parsed) {
  const root = document.querySelector("#board-layout-sidebar, .sidebar-content") || document;
  const listSelector = "wc-simple-move-list, wc-move-list, .move-list-component, .move-list";
  const results = root.querySelectorAll(`:is(${listSelector}) .game-result`);
  if (results.length !== 1) return null;
  const list = results[0].closest(listSelector);
  const result = results[0].textContent.replace(/\s/g, "").replace(/[–−]/g, "-").replace(/½/g, "1/2");
  if (!/^(1-0|0-1|1\/2-1\/2)$/.test(result)) return null;
  for (const link of document.querySelectorAll(".game-over-modal-shell-buttons a[href], .game-review-buttons-component a[href]")) {
    const target = parseGameId(link.pathname);
    if (target && (target.type !== "computer" || parsed && target.id !== parsed.id)) return null;
  }
  const nodes = list.querySelectorAll(".main-line-ply, .main-line-row > .node");
  if (!nodes.length || nodes.length > 1024) return null;
  const moves = [];
  for (const node of nodes) {
    const i = moves.length, row = node.closest("[data-whole-move-number]");
    if (row && Number(row.dataset.wholeMoveNumber) !== Math.floor(i / 2) + 1 ||
        node.classList.contains(i % 2 ? "white-move" : "black-move") ||
        node.dataset.node && node.dataset.node !== "0-" + i) return null;
    const label = node.querySelector(".node-highlight-content") || node;
    const san = moveNodeSan(label);
    if (!san || san.length > 16) return null;
    moves.push(san);
  }
  function player(seat) {
    const block = document.querySelector(".player-" + seat + ", .board-layout-" + seat);
    return block?.querySelector("[class*='username'], [data-test-element='user-tagline-username']")?.textContent.trim().slice(0, 80);
  }
  return { moves, result, top: player("top"), bottom: player("bottom") };
}

// Appearance and placement-specific sizing come from the extension's content-button.css.
// Platform class names are used only for locating insertion points, never for styling our button.
function buildReviewButton(placement, mt = 14, mb = 3) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `chess-analyzer-free-review chess-analyzer-free-review--${placement}`;
  btn.style.setProperty("--chess-review-margin-top", `${mt}px`);
  btn.style.setProperty("--chess-review-margin-bottom", `${mb}px`);
  // Logo is an extension file → loaded via browserAPI.runtime.getURL (listed in web_accessible_resources).
  const logoUrl = browserAPI.runtime.getURL("icons/icon.png");
  const logo = document.createElement("img");
  logo.className = "chess-analyzer-free-review-logo";
  logo.src = logoUrl;
  logo.alt = "";
  const mark = document.createElement("span");
  mark.className = "chess-analyzer-free-review-mark";
  mark.setAttribute("aria-hidden", "true");
  mark.append(logo);
  const label = document.createElement("span");
  label.className = "chess-analyzer-free-review-label";
  setReviewLabel(label, FREE_REVIEW_LABEL);
  btn.append(mark, label);
  // The game review preview (accuracy + badge tally) mounts beneath this button once the game is
  // over. It is a convenience layer only: the button and the review work without it.
  globalThis.ChessReviewButtonPreview?.register(btn, { getContext: reviewPreviewContext, api: browserAPI, label });
  let resetTimer = null;
  // The current click's operation token. A reply that arrives after a newer click must not touch
  // the button: it describes a game the user has already moved on from (upstream 2265b1de).
  let opening = null;

  btn.addEventListener("click", () => {
    const operation = (opening = {});
    btn.disabled = true;
    // Visual cue that the click registered: change text + disable (dims the button). Kept visible for
    // a fixed moment, then restored unconditionally so it can never get stuck. (Don't reset on the
    // background's reply — that fires almost instantly and made the cue flash by too fast to see.)
    setReviewLabel(label, "Opening review…");
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => resetFreeReviewButton(btn, label), 5000);
    try {
      // After an extension reload the old content script loses its context — sendMessage throws
      // (Chrome) or rejects (Firefox), depending on when the context is invalidated.
      browserAPI.runtime.sendMessage({ type: "freeGameReview" }).then((result) => {
        if (opening !== operation) return;   // a newer click owns the button now
        // Only an explicit, expected failure changes the cue: a bot game whose page does not expose
        // a usable move list gets its reason on the button instead of a silent reset. A missing or
        // ok result leaves the five-second reset to run — the busy cue is the feedback either way.
        if (result && result.ok === false && result.code === "COMPUTER_GAME") {
          clearTimeout(resetTimer);
          btn.disabled = false;
          setReviewLabel(label, "Couldn't open review — retry");
          globalThis.ChessReviewButtonPreview?.setTitle?.(btn, result.error);
        }
      }).catch(() => {
        if (opening !== operation) return;
        clearTimeout(resetTimer);
        btn.disabled = false;
        setReviewLabel(label, "Reload the page ↻");
      });
    } catch (e) {
      clearTimeout(resetTimer);
      btn.disabled = false;
      setReviewLabel(label, "Reload the page ↻");
      // An existing content script is detached when the extension is reloaded. It cannot
      // reconnect itself; the tab must load once more to receive the new script.
      console.info("[Chess Analyzer] The extension was updated. Reload this tab to reconnect the review button.");
    }
  });
  return btn;
}

// (1) Game-over modal: beneath "Game Review", above the New/Rematch row.
function fitModalReviewButton(btn, buttonsContainer) {
  const primary = firstEl(buttonsContainer, CC.modalPrimaryCta);
  // Measure layout only; our appearance stays defined by the extension stylesheet.
  // offsetWidth avoids measuring an entrance animation's transformed scale.
  if (primary && primary.offsetWidth > 0) {
    const width = `${primary.offsetWidth}px`;
    if (btn.style.getPropertyValue("--chess-review-modal-width") !== width) {
      btn.style.setProperty("--chess-review-modal-width", width);
    }
  }
}

function injectModalReviewButton(buttonsContainer) {
  const existing = buttonsContainer.querySelector(".chess-analyzer-free-review");
  if (existing) {
    fitModalReviewButton(existing, buttonsContainer);
    return;
  }
  // Smaller top margin than the sidebar so our button + the New/Rematch row sit higher in the modal.
  const btn = buildReviewButton("modal", 6, 3);
  const secondaryRow = firstEl(buttonsContainer, CC.modalSecondaryRow);
  if (secondaryRow) buttonsContainer.insertBefore(btn, secondaryRow);
  else buttonsContainer.appendChild(btn);
  fitModalReviewButton(btn, buttonsContainer);
  console.log("[Chess Analyzer] injected review button (modal)");
}

// (2) Play-page sidebar: beneath chess.com's "Game Review" CTA, inside its existing container.
// Our own stylesheet fills the container width. The moves list above is the sidebar's flex-growing
// scroll area and the sidebar is height-locked to the board, so adding this button automatically
// shortens the moves list rather than making the sidebar taller — exactly the trade-off we want.
function injectSidebarReviewButton(emphasisContent) {
  const reviewBtns = firstEl(emphasisContent, CC.sidebarReviewButtons);
  if (!reviewBtns) return;
  // Wait until chess.com has actually rendered its own Game Review CTA. Injecting into the section
  // while Vue is still building it corrupts Vue's child diffing and stalls the whole section — it
  // then only appears after a click forces a fresh render. The CTA's presence means it's ready.
  const cta = firstEl(reviewBtns, CC.sidebarCta);
  if (!cta) return;
  if (reviewBtns.querySelector(".chess-analyzer-free-review")) return;
  const btn = buildReviewButton("sidebar");
  cta.insertAdjacentElement("afterend", btn);
  console.log("[Chess Analyzer] injected review button (sidebar)");
}

// (3) Guest games: Chess.com offers guests no Game Review at all, so neither anchor above is ever
// rendered — and guests are exactly the players with no other way to review. The play sidebar is
// always present, so once the game is over (its move list states a result) our button goes at its
// foot, below the moves.
function injectPanelReviewButton(container) {
  if (container.querySelector(".chess-analyzer-free-review")) return;
  // Only when Chess.com offers no review of its own (otherwise that row already has our button).
  if (firstEl(document, CC.sidebarEmphasis) || firstEl(document, CC.modalContext)) return;
  if (!readGameResult()) return;
  container.appendChild(buildReviewButton("panel", 10, 10));
  console.log("[Chess Analyzer] injected review button (panel)");
}

(function watchForReviewSpots() {
  let modalTimer = null, sidebarTimer = null;
  let modalRoot = null, sidebarRoot = null, scheduled = false;
  const tryInject = () => {
    // (1) Modal.
    const modal = firstEl(document, CC.modalContainer);
    modalRoot = modal;
    if (modal) {
      injectModalReviewButton(modal);
    } else if (firstEl(document, CC.modalContext) && !modalTimer) {
      // A game-over modal is on screen but its button row wasn't found — recheck shortly, then warn.
      modalTimer = setTimeout(() => {
        modalTimer = null;
        if (firstEl(document, CC.modalContext) && !firstEl(document, CC.modalContainer)) {
          warnMarkupChanged("modal", "a game-over modal was detected");
        }
      }, 4000);
    }
    // (2) Sidebar. The review section only renders post-game, so if it's present but our button still
    // isn't there a few seconds later, an inner selector (review-buttons / CTA) likely changed.
    const emphasis = firstEl(document, CC.sidebarEmphasis);
    sidebarRoot = emphasis;
    if (emphasis) {
      injectSidebarReviewButton(emphasis);
      if (!emphasis.querySelector(".chess-analyzer-free-review") && !sidebarTimer) {
        sidebarTimer = setTimeout(() => {
          sidebarTimer = null;
          const emph = firstEl(document, CC.sidebarEmphasis);
          if (emph && !emph.querySelector(".chess-analyzer-free-review")) {
            warnMarkupChanged("sidebar", "the game-review sidebar was detected");
          }
        }, 6000);
      }
    }
    // (3) Play sidebar — a guest game has no review UI of its own to anchor to.
    if (!firstEl(document, CC.sidebarEmphasis) && !firstEl(document, CC.modalContext)) {
      const panel = firstEl(document, CC.panelContainer);
      if (panel) injectPanelReviewButton(panel);
    }
    // The preview card lives beside our button; chess.com re-renders these rows, so a dropped card
    // is re-mounted (and a page that moved to another game re-asks) by the same scan.
    globalThis.ChessReviewButtonPreview?.refresh();
  };
  // The page mutates constantly (clocks, tallies, animated coach speech). Only work that can affect
  // our injection point is worth a scan, and several such changes in one frame are one scan.
  // The result row is included because it is what makes a guest game's button appear.
  const relevantSelector = [...CC.modalContainer, ...CC.modalContext, ...CC.sidebarEmphasis,
    ".game-result", ".main-line-row.result-row"].join(",");
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    const run = () => { scheduled = false; tryInject(); };
    // Hidden pages may suspend animation frames; retain post-game recovery there.
    if (document.hidden || typeof requestAnimationFrame !== "function") setTimeout(run, 32);
    else requestAnimationFrame(run);
  };
  const observer = new MutationObserver(records => {
    // A replaced injection point has to be found again even though nothing matched by selector yet.
    if (modalRoot && !modalRoot.isConnected || sidebarRoot && !sidebarRoot.isConnected) { schedule(); return; }
    for (const record of records) {
      if (record.target.closest?.(".chess-analyzer-free-review")) continue;
      if (modalRoot?.contains(record.target) || sidebarRoot?.contains(record.target)
        || [...record.addedNodes].some(node => node.nodeType === 1
          && (node.matches(relevantSelector) || node.querySelector(relevantSelector)))) { schedule(); return; }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener("resize", tryInject);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) tryInject(); });
  tryInject();
})();

browserAPI.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === "getGameInfo") {
    const parsed = parseGameId(location.pathname);
    // A bot game's URL may carry no numeric id at all (/play/computer), so the page itself is the
    // only source: report its main-line score sheet when this is a computer page.
    const computer = parsed?.type === "computer" || /^\/(?:game|play)\/computer\/?$/i.test(location.pathname);
    sendResponse({
      ok: true,
      url: location.href,
      gameId: parsed?.id || null,
      gameType: computer ? "computer" : parsed?.type || null,
      ...(computer ? { computerGame: computerScoreSheet(parsed) } : {}),
      username: detectUsername(), // POV/bottom player (or null) — kept for back-compat
      usernames: detectUsernames(), // every readable player, best → worst archive to search
      countries: detectCountries(), // { usernameLower: countryId } scraped from the player flags
      flip: detectFlip(),         // user's board perspective from ?flip= or the board (true=Black at bottom)
      perspective: detectPerspective(), // signed-in account + bottom player, for identity
      // The page's own move list + result. The last import fallback: a guest game has no public
      // archive and /callback/live/game/{id} 404s for it, so these are the only copy of the game.
      movetext: readMoveListText(),
      result: readGameResult(),
    });
    if (globalThis.CHESS_REVIEW_DEBUG === true) {
      const mt = readMoveListText() || "";
      console.log("[Chess Analyzer] getGameInfo →", {
        gameId: parsed?.id || null, flip: detectFlip(), movetextLen: mt.length, result: readGameResult(),
        usernames: detectUsernames(),
      });
    }
    return true;
  }
  if (msg && msg.type === "getDomMoves") {
    sendResponse({ ok: true, moveListText: readMoveListText() });
    return true;
  }
});
