// The product's visible name, in one place.
//
// Everything a person reads (console title and wordmark, the orchestrator's label, the world's
// titles, the From name and subject prefix of email) comes from here, so a rename is one
// setting: ALBERT_BRAND_NAME=Amalia. Identifiers stay as they are on purpose (env prefixes,
// the /albert skill, Docker volume names, store folders, the X-Albert-Board header): renaming
// those breaks installs and loses data, and the rename plan (docs/proposals/rename.md) moves
// them in a later phase with aliases.
//
// Pure: reads only the env object it is given, so the console, the runner and tests agree.

export const DEFAULT_BRAND = Object.freeze({
  name: "Albert",
  acronym: "A.L.B.E.R.T.",
  expansion: "Agentic Loop Broker for Execution, Reasoning & Tasking",
  tag: "albert",
});

// A brand reaches HTML titles, SVG text, Godot labels and mail headers. Letters, digits,
// spaces and a few marks are enough for a name and keep every one of those sinks safe.
function clean(v, max) {
  return String(v ?? "")
    .normalize("NFC")
    .replace(/[^\p{L}\p{N} .&'-]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** "Amalia" -> "A.M.A.L.I.A.". Longer names (two words or more than 8 letters) stay plain. */
export function acronymOf(name) {
  const letters = String(name).replace(/[^\p{L}\p{N}]/gu, "");
  if (!letters || /\s/.test(String(name).trim()) || letters.length > 8) return String(name).toUpperCase();
  return letters.toUpperCase().split("").join(".") + ".";
}

/** The lowercase word used in subject tags like "[amalia acme/shop]". */
export function tagOf(name) {
  return String(name).normalize("NFKD").replace(/[^A-Za-z0-9]/g, "").toLowerCase() || DEFAULT_BRAND.tag;
}

/**
 * { name, acronym, expansion, tag } from ALBERT_BRAND_NAME, ALBERT_BRAND_ACRONYM and
 * ALBERT_BRAND_EXPANSION. AMALIA_* spellings are read too, so a renamed .env works as is.
 */
export function brandFromEnv(env = process.env) {
  const pick = (k) => env[`ALBERT_${k}`] ?? env[`AMALIA_${k}`];
  const name = clean(pick("BRAND_NAME"), 24);
  if (!name || name.toLowerCase() === DEFAULT_BRAND.name.toLowerCase()) {
    // Same name: still honor a custom acronym or expansion if one was given.
    const acronym = clean(pick("BRAND_ACRONYM"), 24) || DEFAULT_BRAND.acronym;
    const expansion = clean(pick("BRAND_EXPANSION"), 80) || DEFAULT_BRAND.expansion;
    return { ...DEFAULT_BRAND, acronym, expansion };
  }
  return {
    name,
    acronym: clean(pick("BRAND_ACRONYM"), 24) || acronymOf(name),
    // The old expansion spells ALBERT; a new name gets none unless one is set.
    expansion: clean(pick("BRAND_EXPANSION"), 80) || "",
    tag: tagOf(name),
  };
}

/**
 * Subject tags written under either name must keep working after a rename: a reply to a mail
 * sent before the switch still carries "[albert ...]". Returns a regex alternation, escaped.
 */
export function tagAlternation(brand = DEFAULT_BRAND) {
  const tags = new Set([DEFAULT_BRAND.tag, "amalia", brand.tag].filter(Boolean));
  return [...tags].map((t) => t.replace(/[^a-z0-9]/g, "")).join("|");
}
