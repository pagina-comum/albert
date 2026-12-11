// _looks.mjs - how agents look and what the office floor looks like. Pure: a catalog, the
// default look of every roster agent, and validators. _workspace.mjs stores the choices
// (it stays the only module that writes the workspace); the console serves them; the Godot
// world and the console's SVG avatars both draw from the same names.
//
// A look is four choices, each from the catalog:
//   body       the silhouette (classic robot, round, boxy, slim, drone, cat, owl, ghost)
//   eyes       dots, visor, wide, sleepy, happy, mono
//   accessory  none, headset, cap, glasses, beret, hardhat, bowtie, crown, monocle, scarf
//   color      "class" (the agent's class color: producers amber, critics violet, ...) or a
//              palette name, or "#rrggbb"
//
// A background is a preset floor, an optional tint and an optional image file name. The
// project's background wins over its customer's, which wins over the default grid.

export const BODIES = ["classic", "round", "boxy", "slim", "drone", "cat", "owl", "ghost"];
export const EYES = ["dots", "visor", "wide", "sleepy", "happy", "mono"];
export const ACCESSORIES = ["none", "headset", "cap", "glasses", "beret", "hardhat", "bowtie", "crown", "monocle", "scarf"];

// Picked to stay readable on both the dark and the light theme.
export const PALETTE = {
  amber: "#f5b300",
  cyan: "#22d3ee",
  violet: "#b07aff",
  green: "#2ed67a",
  coral: "#ff7a59",
  rose: "#f2589b",
  sky: "#4c9dff",
  lime: "#9bd636",
  slate: "#8094a3",
  gold: "#e0b84a",
};
export const COLORS = ["class", ...Object.keys(PALETTE)];

export const BACKGROUND_PRESETS = ["grid", "office", "blueprint", "night", "garden", "dots", "plain"];
export const BACKGROUND_IMAGE_EXT = [".png", ".jpg", ".jpeg", ".webp"];
export const DEFAULT_BACKGROUND = Object.freeze({ preset: "grid", tint: null, image: null });

export const CATALOG = Object.freeze({
  bodies: BODIES,
  eyes: EYES,
  accessories: ACCESSORIES,
  colors: COLORS,
  palette: PALETTE,
  background_presets: BACKGROUND_PRESETS,
});

// Every roster agent starts with a look that hints at the job, so the office reads at a
// glance before anyone customizes anything.
export const DEFAULT_LOOKS = Object.freeze({
  "loop-planner": { body: "slim", eyes: "visor", accessory: "glasses", color: "class" },
  "loop-product-owner": { body: "round", eyes: "happy", accessory: "crown", color: "rose" },
  "loop-project-manager": { body: "classic", eyes: "wide", accessory: "headset", color: "sky" },
  "loop-worker": { body: "classic", eyes: "dots", accessory: "cap", color: "class" },
  "loop-designer": { body: "round", eyes: "happy", accessory: "beret", color: "class" },
  "loop-data-scientist": { body: "boxy", eyes: "wide", accessory: "glasses", color: "class" },
  "loop-researcher": { body: "owl", eyes: "wide", accessory: "none", color: "class" },
  "loop-devops": { body: "boxy", eyes: "visor", accessory: "hardhat", color: "class" },
  "refactor-worker": { body: "classic", eyes: "dots", accessory: "headset", color: "class" },
  "loop-verifier-dev": { body: "slim", eyes: "mono", accessory: "headset", color: "class" },
  "loop-qa": { body: "round", eyes: "wide", accessory: "glasses", color: "class" },
  "loop-skeptic-research": { body: "owl", eyes: "sleepy", accessory: "monocle", color: "class" },
  "code-reviewer": { body: "cat", eyes: "dots", accessory: "bowtie", color: "class" },
  "security-reviewer": { body: "boxy", eyes: "visor", accessory: "none", color: "class" },
  "performance-reviewer": { body: "drone", eyes: "mono", accessory: "none", color: "class" },
  "loop-cleanup": { body: "drone", eyes: "happy", accessory: "none", color: "class" },
  "loop-scribe": { body: "ghost", eyes: "happy", accessory: "scarf", color: "class" },
  "doc-writer": { body: "ghost", eyes: "dots", accessory: "beret", color: "class" },
  "codebase-locator": { body: "drone", eyes: "visor", accessory: "none", color: "class" },
});

// FNV-1a: stable across runs and platforms, so an unknown agent keeps the same face.
function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** The look an agent has when nobody has customized it. */
export function defaultLook(name) {
  if (DEFAULT_LOOKS[name]) return { ...DEFAULT_LOOKS[name] };
  const h = hash(String(name || "guest"));
  return {
    body: BODIES[h % BODIES.length],
    eyes: EYES[(h >>> 8) % EYES.length],
    accessory: ACCESSORIES[(h >>> 16) % ACCESSORIES.length],
    color: "class",
  };
}

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Checks a (partial) look; throws a message a person can act on. Returns the cleaned patch. */
export function validateLook(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("a look is an object: {body, eyes, accessory, color}");
  const out = {};
  const pick = (key, allowed) => {
    if (patch[key] === undefined) return;
    const v = String(patch[key]);
    if (!allowed.includes(v)) throw new Error(`${key} must be one of ${allowed.join(", ")}`);
    out[key] = v;
  };
  pick("body", BODIES);
  pick("eyes", EYES);
  pick("accessory", ACCESSORIES);
  if (patch.color !== undefined) {
    const c = String(patch.color);
    if (!COLORS.includes(c) && !HEX.test(c)) throw new Error(`color must be one of ${COLORS.join(", ")} or #rrggbb`);
    out.color = c;
  }
  for (const k of Object.keys(patch)) {
    if (!["body", "eyes", "accessory", "color"].includes(k)) throw new Error(`unknown look field ${k}`);
  }
  return out;
}

/** Agent names are roster names: letters, digits, dot, dash, underscore. */
export function isAgentName(name) {
  return typeof name === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name);
}

/** Merges saved looks over the defaults for every name given. */
export function effectiveLooks(saved, names) {
  const out = {};
  const all = new Set([...names, ...Object.keys(saved || {})]);
  for (const n of all) {
    if (!isAgentName(n)) continue;
    let s = {};
    try {
      s = validateLook((saved || {})[n] || {});
    } catch {
      s = {}; // a hand-edited file with a typo falls back to the default, never breaks the view
    }
    out[n] = { ...defaultLook(n), ...s, customized: !!(saved && saved[n]) };
  }
  return out;
}

/** Checks a background; null clears it. Throws on anything the viewers could not draw. */
export function validateBackground(bg) {
  if (bg === null) return null;
  if (!bg || typeof bg !== "object" || Array.isArray(bg)) throw new Error("a background is an object: {preset, tint, image}");
  const out = { preset: "grid", tint: null, image: null };
  if (bg.preset !== undefined && bg.preset !== null) {
    if (!BACKGROUND_PRESETS.includes(String(bg.preset))) throw new Error(`preset must be one of ${BACKGROUND_PRESETS.join(", ")}`);
    out.preset = String(bg.preset);
  }
  if (bg.tint !== undefined && bg.tint !== null && bg.tint !== "") {
    const t = String(bg.tint);
    if (!HEX.test(t) && !PALETTE[t]) throw new Error("tint must be #rrggbb or a palette name");
    out.tint = PALETTE[t] || t;
  }
  if (bg.image !== undefined && bg.image !== null && bg.image !== "") {
    out.image = backgroundImageName(String(bg.image));
  }
  for (const k of Object.keys(bg)) {
    if (!["preset", "tint", "image"].includes(k)) throw new Error(`unknown background field ${k}`);
  }
  return out;
}

/** A bare file name inside <workspace>/backgrounds, with an image extension. Throws otherwise. */
export function backgroundImageName(name) {
  const lower = name.toLowerCase();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name) || name.includes("..")) throw new Error("image must be a plain file name in the workspace's backgrounds folder");
  if (!BACKGROUND_IMAGE_EXT.some((e) => lower.endsWith(e))) throw new Error(`image must end in ${BACKGROUND_IMAGE_EXT.join(", ")}`);
  return name;
}

/** Project beats customer beats the default grid. Each level is a whole background, not merged. */
export function effectiveBackground(customerBg, projectBg) {
  const pick = projectBg || customerBg || null;
  return { ...DEFAULT_BACKGROUND, ...(pick || {}), source: projectBg ? "project" : customerBg ? "customer" : "default" };
}
