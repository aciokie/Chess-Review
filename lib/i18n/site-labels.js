// Only these extension-owned labels are sent to content scripts.
// SITE_LABELS are the injected button's own strings; PREVIEW_LABELS are the post-game preview
// card's (button-preview-content.js renders them through the same `text()` map, so a language
// switch repaints the card in place). Both lists stay small and extension-owned on purpose: a
// player's names, an opening name or an engine error message is NEVER sent into the isolated world.
export const SITE_LABELS = [
  "Analyze with Chess Review", "Opening review…", "Couldn't open review — retry", "Reload the page ↻",
  "Open your full game review", "Accuracy preview unavailable", "Estimating your game’s accuracy…",
  "White", "Black", "You", "{0} · No scored decisions", "{0} played with {1} accuracy",
  "Estimated locally at depth 8. The full review may give a different score.", "From your saved full review.",
  "The extension didn't confirm opening the review. Reload the page and try again.",
];

export const PREVIEW_LABELS = [
  "Game review preview", "Estimating…", "Scoring every move at 20,000 nodes…",
  "Unavailable", "Retry", "Estimate", "Full review",
  "Quick 20,000-node pass. Open the review for the exact scores.",
  "From your saved review of this game.",
  "This game isn't in the public archive yet — it can take a few seconds to appear.",
  "This game has no result yet, so there is nothing to estimate.",
  "This game can't be estimated — the preview only scores standard chess.",
  "Too many previews are running at once. Try again in a moment.",
  "The preview engine couldn't start in this browser. The full review uses a different engine and still works.",
  "The preview engine didn't come up. Try again, or open the full review.",
  "Scoring took too long on this machine. Try again, or open the full review.",
  "The game changed while the preview was being computed.",
  "The preview stopped before it finished.",
  "The preview couldn't be computed for this game. The full review still works.",
  "The extension was updated or reloaded — reload this page to reconnect.",
];
