// The visible name is one setting; identifiers and old subject tags keep working.
import { test } from "node:test";
import assert from "node:assert/strict";
import { acronymOf, brandFromEnv, DEFAULT_BRAND, LEGACY_BRAND, tagAlternation, tagOf } from "../harness/runtime/_brand.mjs";

test("no setting gives Amalia, with its acronym, expansion and tag", () => {
  const b = brandFromEnv({});
  assert.deepEqual(b, DEFAULT_BRAND);
  assert.equal(b.name, "Amalia");
  assert.equal(b.acronym, "A.M.A.L.I.A.");
  assert.equal(b.tag, "amalia");
  assert.match(b.expansion, /^Autonomous Multi-Agent Loop/);
  assert.deepEqual(brandFromEnv({ ALBERT_BRAND_NAME: "amalia" }), DEFAULT_BRAND);
});

test("ALBERT_BRAND_NAME=Albert brings the old name back whole", () => {
  assert.deepEqual(brandFromEnv({ ALBERT_BRAND_NAME: "albert" }), LEGACY_BRAND);
  assert.equal(brandFromEnv({ ALBERT_BRAND_NAME: "Albert", ALBERT_BRAND_ACRONYM: "AL" }).acronym, "AL");
});

test("a new name gets a dotted acronym, its own tag and no expansion", () => {
  const b = brandFromEnv({ ALBERT_BRAND_NAME: "Faina" });
  assert.equal(b.acronym, "F.A.I.N.A.");
  assert.equal(b.tag, "faina");
  assert.equal(b.expansion, "");
});

test("AMALIA_ spellings are read, accents survive in the name and fold in the tag", () => {
  const b = brandFromEnv({ AMALIA_BRAND_NAME: "Amélia", AMALIA_BRAND_EXPANSION: "Agents Managed As a Loop" });
  assert.equal(b.name, "Amélia");
  assert.equal(b.tag, "amelia");
  assert.equal(b.expansion, "Agents Managed As a Loop");
});

test("markup and long names are cleaned", () => {
  const b = brandFromEnv({ ALBERT_BRAND_NAME: "<script>x</script> Team Hive" });
  assert.ok(!/[<>/]/.test(b.name + b.acronym));
  assert.equal(acronymOf("Team Hive"), "TEAM HIVE");
  assert.equal(acronymOf("Supercalifragilistic"), "SUPERCALIFRAGILISTIC");
  assert.equal(tagOf("!!!"), "amalia");
});

test("old [albert ...] tags stay accepted after a rename", () => {
  const alt = tagAlternation(brandFromEnv({ ALBERT_BRAND_NAME: "Faina" }));
  const re = new RegExp(`^\\[(?:${alt}) `);
  for (const t of ["albert", "amalia", "faina"]) assert.ok(re.test(`[${t} acme/shop]`), t);
  assert.ok(!re.test("[other acme/shop]"));
});

test("the notifier writes [amalia ...] by default and still reads [albert ...] replies", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "brand-"));
  // A child process: the notifier reads the brand once, at load.
  const script = `
    const N = await import(${JSON.stringify(new URL("../harness/runtime/_notify.mjs", import.meta.url).href)});
    const key = "k".repeat(32);
    const ref = N.subjectRef("acme", "shop", "C-5", key);
    const old = ref.replace("[amalia ", "[albert ");
    console.log(JSON.stringify({ ref, now: N.parseRef("Re: " + ref, key), old: N.parseRef("Re: " + old, key) }));`;
  const out = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, ALBERT_BRAND_NAME: "", AMALIA_BRAND_NAME: "", ALBERT_WORKSPACE_ROOT: join(dir, "ws"), ALBERT_STORE_ROOT: join(dir, "store") },
    encoding: "utf8",
  }));
  assert.match(out.ref, /^\[amalia acme\/shop\/C-5 k=[0-9a-f]{12}\]$/);
  assert.equal(out.now.valid, true);
  assert.equal(out.old.valid, true);
  assert.equal(out.old.card, "C-5");
});
