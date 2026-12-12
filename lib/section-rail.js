// Section rail: Review / Learn / Playstyle buttons beside the panels.
// Adapted from upstream; simplified for this fork — no profile/learn workspaces,
// just section switching on the analysis page.
export const SECTIONS = Object.freeze([
  {id: "review", label: "Review"},
  {id: "learn", label: "Learn"},
  {id: "playstyle", label: "Playstyle"},
]);

// Icon strokes (24x24).
export const SECTION_ICONS = Object.freeze({
  review: {
    paths: ["M3 7V3h4 M17 3h4v4 M21 17v4h-4 M7 21H3v-4"],
    fill: [
      "M7 18.5v-1.3c0-.7.4-1.2 1-1.6 1.6-.9 2.9-2.1 3.3-4l-3.2 1.8",
      "c-.35.2-.8.1-1.05-.2l-.9-1.1a.9.9 0 0 1 .1-1.2L9.8 7.7V5.4",
      "l2.6 1.45c3.5.65 5.2 3.6 5.2 8.1v3.55H7Z",
      "M10.7 8.9a.7.7 0 1 0 0 1.4.7.7 0 1 0 0-1.4Z",
    ].join(" "),
  },
  learn: {paths: ["M12 6.5C10.4 5.2 8 4.6 4 4.8v13.4c4-.2 6.4.4 8 1.7", "M12 6.5c1.6-1.3 4-1.9 8-1.7v13.4c-4-.2-6.4.4-8 1.7z"]},
  playstyle: {paths: ["M6.2 7.4A7.5 7.5 0 0 1 19.5 12v1.6", "M4.5 15.8V12c0-.9.2-1.8.5-2.6", "M8.4 19.6c.4-1.2.6-2.5.6-3.9V12a3 3 0 0 1 6 0v1.6c0 2.2-.4 4.3-1.2 6.2", "M12 12v3.4c0 1.8-.3 3.5-1 5.1", "M18.6 17.4c-.2.9-.5 1.8-.9 2.6"]},
});

const SVG_NS = "http://www.w3.org/2000/svg";

export function createSectionIcon(doc, id) {
  const {paths, fill} = SECTION_ICONS[id];
  const svg = doc.createElementNS(SVG_NS, "svg");
  for (const [key, value] of Object.entries({viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.9", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true"})) svg.setAttribute(key, value);
  for (const d of paths) {
    const path = doc.createElementNS(SVG_NS, "path");
    path.setAttribute("pathLength", "1"); path.setAttribute("d", d);
    svg.append(path);
  }
  if (fill) {
    const path = doc.createElementNS(SVG_NS, "path");
    path.setAttribute("d", fill);
    path.setAttribute("fill", "currentColor");
    path.setAttribute("stroke", "none");
    svg.append(path);
  }
  return svg;
}

export function createSectionRail({document: doc, onSelect, motion = () => true}) {
  const view = doc.defaultView;
  const make = (tag, className, attrs = {}) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    return node;
  };
  const nav = make("nav", "section-rail", {"aria-label": "Sections"});
  nav.hidden = true;
  const spark = make("span", "section-rail-spark", {"aria-hidden": "true"});
  nav.append(spark);
  const buttons = new Map();
  for (const [index, {id, label}] of SECTIONS.entries()) {
    if (index) nav.append(make("span", "section-rail-thread", {"aria-hidden": "true"}));
    const button = make("button", "section-btn", {type: "button", "data-section": id});
    const disc = make("span", "section-btn-disc");
    disc.append(createSectionIcon(doc, id));
    const text = make("span", "section-btn-label");
    text.textContent = label;
    button.append(disc, text);
    button.addEventListener("click", () => onSelect?.(id));
    buttons.set(id, button);
    nav.append(button);
  }

  let current = null;
  const syncMotion = () => { nav.dataset.motion = motion() ? "on" : "off"; };
  const reduced = () => nav.dataset.motion === "off" || view?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  const timers = new Map();
  function replay(node, className, duration = 900) {
    const key = node.dataset.section + className;
    view?.clearTimeout(timers.get(key));
    node.classList.remove(className);
    void node.offsetWidth;
    node.classList.add(className);
    timers.set(key, view?.setTimeout(() => node.classList.remove(className), duration));
  }
  const centerOf = button => {
    const disc = button.querySelector(".section-btn-disc");
    return button.offsetTop + disc.offsetTop + disc.offsetHeight / 2;
  };
  function travel(from, to) {
    if (reduced() || !spark.animate || nav.hidden || nav.classList.contains("is-compact")) return;
    const a = centerOf(from), b = centerOf(to), length = spark.offsetHeight || 0;
    spark.getAnimations?.().forEach(animation => animation.cancel());
    spark.animate([
      {transform: `translateY(${a - length / 2}px) scaleY(.4)`, opacity: 0},
      {opacity: 1, offset: .25},
      {transform: `translateY(${b - length / 2}px) scaleY(1)`, opacity: 0},
    ], {duration: 520, easing: "cubic-bezier(.55,0,.25,1)"});
  }

  function set(id, {animate = true} = {}) {
    syncMotion();
    if (!buttons.has(id) || id === current) return;
    const previous = buttons.get(current);
    current = id;
    for (const [key, button] of buttons) {
      const active = key === id;
      button.classList.toggle("is-current", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    nav.dataset.current = id;
    const next = buttons.get(id);
    if (!animate || !previous) {
      nav.classList.add("section-rail-instant");
      void nav.offsetWidth;
      nav.classList.remove("section-rail-instant");
      return;
    }
    travel(previous, next);
    replay(next, "is-arriving");
  }

  function acknowledge(id) {
    const button = buttons.get(id);
    if (button && !reduced()) replay(button, "is-here");
  }

  function place(rect, {top: headerBottom = 0, hidden = false, bottom: limit = Infinity} = {}) {
    syncMotion();
    if (hidden) { nav.hidden = true; return false; }
    const width = view?.innerWidth || 0, height = view?.innerHeight || 0;
    const wasCompact = nav.classList.contains("is-compact");
    const rowHeight = wasCompact ? nav.offsetHeight : 0;
    const scale = Math.min(Math.max((rect?.width || 0) / 570, .8), 1.8);
    const left = (rect?.right || 0) + 30 * scale;
    const top = Math.max((rect?.top || 0) - rowHeight, headerBottom + 8);
    let bottom = Math.min((rect?.bottom || 0) - rowHeight, height - 8);
    if (limit < bottom && limit - top >= 230 * scale) bottom = limit;
    const fits = !!rect?.width && left + 72 * scale + 8 + rowHeight <= width && bottom - top >= 230 * scale;
    const layoutChanged = nav.hidden || wasCompact === fits;
    if (layoutChanged) nav.classList.add("section-rail-instant");
    nav.classList.toggle("is-compact", !fits);
    nav.style.setProperty("--rail-s", fits ? scale.toFixed(4) : ".6");
    nav.style.left = fits ? `${left.toFixed(1)}px` : "";
    nav.style.top = `${(fits ? top : headerBottom).toFixed(1)}px`;
    nav.style.height = fits ? `${(bottom - top).toFixed(1)}px` : "";
    nav.hidden = false;
    if (layoutChanged) { void nav.offsetWidth; nav.classList.remove("section-rail-instant"); }
    return fits;
  }

  return {element: nav, buttons, set, acknowledge, place, get current() { return current; }};
}
