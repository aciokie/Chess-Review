import { browserAPI } from "./browser-compat.js";
import { LearningWorkspace } from "./lib/learning/workspace.js";
import { createLearningAnalysisEngine } from "./lib/learning/engine.js";

const root = document.querySelector("#root > .app");
const BOARD_THEMES = {
  green: ["#e9edcc", "#6f9c54"], walnut: ["#efd8b6", "#b48764"], slate: ["#dfe3e9", "#8a97a8"],
  ocean: ["#dbe7f3", "#6f8fb4"], ink: ["#b9bdc6", "#474c57"], maple: ["#e8cfa0", "#a4703c"],
  emerald: ["#e4ead4", "#46683f"], coral: ["#f7dfca", "#c8835a"],
};
const ACCENTS = {
  "#7fb45f": ["#7fb45f", "#6aa14a", "#11210a"], "#5a8bef": ["#5a8bef", "#4574db", "#06122e"],
  "#d9a544": ["#d9a544", "#c4902f", "#2a1c05"], "#c77edb": ["#c77edb", "#aa5fc1", "#260d30"],
};

function setTheme(settings) {
  const html = document.documentElement;
  // The review fork currently uses its dark theme exclusively. Keep the saved
  // density, accent and board palette while leaving the preference untouched.
  html.dataset.theme = "dark";
  html.dataset.density = settings.density || "compact";
  const custom = [settings.boardCustomLight, settings.boardCustomDark];
  const colors = settings.boardTheme === "custom" && custom.every(color => /^#[0-9a-f]{6}$/i.test(color || ""))
    ? custom : BOARD_THEMES[settings.boardTheme] || BOARD_THEMES.maple;
  html.style.setProperty("--sq-light", colors[0]);
  html.style.setProperty("--sq-dark", colors[1]);
  const accentKey = settings.accent === "custom" ? settings.accentCustom : settings.accent;
  let accent = ACCENTS[accentKey];
  if (!accent && /^#[0-9a-f]{6}$/i.test(accentKey || "")) {
    const channels = [1, 3, 5].map(offset => Number.parseInt(accentKey.slice(offset, offset + 2), 16));
    const strong = channels.map(channel => Math.round(channel * 0.82).toString(16).padStart(2, "0")).join("");
    const luminance = (0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]) / 255;
    accent = [accentKey, `#${strong}`, luminance > 0.58 ? "#11111a" : "#ffffff"];
  }
  accent ||= ACCENTS["#7fb45f"];
  html.style.setProperty("--accent", accent[0]);
  html.style.setProperty("--accent-strong", accent[1]);
  html.style.setProperty("--accent-ink", accent[2]);
  html.classList.toggle("hide-coords", settings.showCoords === false);
}

function pieceFactory(settings, url) {
  return (type, color) => {
    const piece = document.createElement("img");
    const set = settings.pieceStyle === "merida" ? "merida" : "cburnett";
    piece.className = "piece-img";
    piece.dataset.piece = `${color}${type.toUpperCase()}`;
    piece.src = url(`pieces-img/${set}/${piece.dataset.piece}.svg`);
    piece.alt = "";
    piece.draggable = false;
    return piece;
  };
}

async function leaveLearn() {
  try {
    const tab = await browserAPI.tabs.getCurrent();
    if (Number.isInteger(tab?.id)) { await browserAPI.tabs.remove(tab.id); return; }
  } catch {}
  location.replace(browserAPI.runtime.getURL('popup.html'));
}

async function start() {
  if (!browserAPI?.storage?.local || !browserAPI?.runtime?.getURL) {
    root.textContent = "Learn with Chess Review must be opened from the Chess Review extension.";
    return;
  }
  try {
    const { settings: savedSettings = {} } = await browserAPI.storage.local.get("settings");
    const settings = {
      ...savedSettings,
      sound: savedSettings.sound !== false,
      uiAnim: savedSettings.uiAnim !== false,
      moveAnim: savedSettings.moveAnim !== false,
      animSpeed: Number.isFinite(savedSettings.animSpeed) ? savedSettings.animSpeed : 7,
      pieceStyle: savedSettings.pieceStyle || "image",
      engineDepth: savedSettings.engineDepth || 16,
      engineHash: savedSettings.engineHash || 16,
      engineSkill: savedSettings.engineSkill ?? 20,
    };
    setTheme(settings);
    const url = path => browserAPI.runtime.getURL(path);
    const bookPromise = fetch(url("data/book.json")).then(response => {
      if (!response.ok) throw new Error("The offline opening book could not be read.");
      return response.json();
    }).catch(() => ({ epd: {} }));
    const [bookData] = await Promise.all([bookPromise]);
    const workspace = new LearningWorkspace({
      document,
      storage: browserAPI.storage.local,
      makePiece: pieceFactory(settings, url),
      url,
      settings: () => settings,
      book: () => bookData.epd || {},
      createAnalysisEngine: () => createLearningAnalysisEngine(settings),
      returnLabel: 'Close Learn', onClose: leaveLearn,
      // Standalone Learn does not share the review page's event-sound bus. Keep
      // optional review cues silent rather than changing or bypassing sound settings.
      onPuzzleWrong: () => {}, onPuzzleMove: () => {}, onPuzzlePremove: () => {},
      onOpeningMove: () => {}, onFreeMove: () => {}, onPuzzleSuccess: () => {},
    });
    await workspace.open();
  } catch (error) {
    root.textContent = `Learn with Chess Review could not start: ${error.message}`;
  }
}

start();
