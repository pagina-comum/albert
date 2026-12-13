#!/usr/bin/env node
// _wiki.mjs - the documenter's pages, checked and published to the project's wiki.
//
// The documenter (loop-documenter) never calls the wiki: it writes Markdown pages, screenshots
// and a manifest into the run's docs/ folder. This module checks that output (the task's verify
// command) and, once the card is DONE, the dispatcher calls publishDue() to put the pages in
// the wiki. Pages are published directly; each slug keeps its page id in the project's
// wiki.json, so a later run updates the same page instead of adding another.
//
// Provider: ClickUp Docs (API v3 pages, Markdown). Pages go under one section page per kind
// ("Walkthroughs", "Feature guides", ...) inside the Doc you choose. Screenshots are uploaded
// as attachments to a ClickUp task you choose (assets_task_id) and linked from the page;
// without one the page says where each screenshot would be.
//
// Token: CLICKUP_TOKEN from the runner's environment only, like the board sync.
//
// CLI:  node _wiki.mjs check <run-id>                 verify a run's docs/ (exit 1 on errors)
//       node _wiki.mjs pages <cust> <proj>             published pages and their local copies
//       node _wiki.mjs publish [<cust> <proj>]         publish done cards' pages now
//       node _wiki.mjs publish-run <cust> <proj> <card-id> [--run <run-id>]
//       node _wiki.mjs playbooks <cust> <proj>         publish the project's playbook pages now
//
// Playbooks: when the wiki is on, each active playbook gets a page under a "Playbooks"
// section, whose own page lists them and says which background jobs run on local models.
// Pages change only when the playbook (or the routing) does; Amalia stays the source.
// Env:  CLICKUP_TOKEN, ALBERT_CLICKUP_API (https://api.clickup.com),
//       ALBERT_CLICKUP_APP (https://app.clickup.com), for page links

import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import * as W from "./_workspace.mjs";
import { appendRunEvent, readJsonOr, runDir, writeJsonAtomic } from "./_store.mjs";
import { describe, scanText } from "./_secrets.mjs";

const TIMEOUT_MS = 30000;
const MAX_PAGES = 20;
const MAX_PAGE_BYTES = 200 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_ATTEMPTS = 3;
const RETRY_MS = 10 * 60 * 1000;
const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const IMAGE_REF = /!\[([^\]\n]*)\]\(([^)\s]+)\)/g;

export const SECTION_TITLES = {
  walkthrough: "Walkthroughs",
  feature: "Feature guides",
  faq: "FAQ",
  "release-notes": "Release notes",
  process: "Process analysis",
  playbook: "Playbooks",
};

export function configFromEnv(env = process.env) {
  return {
    api: (env.ALBERT_CLICKUP_API || "https://api.clickup.com").replace(/\/+$/, ""),
    app: (env.ALBERT_CLICKUP_APP || "https://app.clickup.com").replace(/\/+$/, ""),
    token: env.CLICKUP_TOKEN || "",
  };
}

const docsDir = (runId) => join(runDir(runId), "docs");

// A path from the manifest must stay inside docs/: no "..", no absolute paths, no backslashes.
function inside(dir, rel) {
  if (typeof rel !== "string" || !rel || rel.includes("\\") || rel.startsWith("/") || /^[A-Za-z]:/.test(rel)) return null;
  const full = resolve(dir, rel);
  const r = relative(dir, full);
  if (!r || r.startsWith("..") || r.split(sep).includes("..")) return null;
  return full;
}

/** Check a run's docs/ folder. Returns { ok, errors, warnings, pages }. */
export function checkRun(runId) {
  const dir = docsDir(runId);
  const errors = [];
  const warnings = [];
  const manifest = readJsonOr(join(dir, "manifest.json"), null);
  if (!manifest) return { ok: false, errors: [`no docs/manifest.json in run ${runId}`], warnings, pages: [] };
  if (manifest.version !== 1) errors.push("manifest version must be 1");
  const list = Array.isArray(manifest.pages) ? manifest.pages : [];
  if (!list.length) errors.push("manifest has no pages");
  if (list.length > MAX_PAGES) errors.push(`at most ${MAX_PAGES} pages per run`);
  const seen = new Set();
  const pages = [];
  for (const [i, p] of list.slice(0, MAX_PAGES).entries()) {
    const at = `page ${i + 1}${p && p.slug ? ` (${p.slug})` : ""}`;
    if (!p || typeof p !== "object") {
      errors.push(`${at}: not an object`);
      continue;
    }
    if (!W.WIKI_SLUG.test(String(p.slug || ""))) errors.push(`${at}: slug must be lowercase letters, digits and hyphens`);
    else if (seen.has(p.slug)) errors.push(`${at}: duplicate slug`);
    seen.add(p.slug);
    if (!W.WIKI_KINDS.includes(p.kind)) errors.push(`${at}: kind must be one of ${W.WIKI_KINDS.join(", ")}`);
    const title = String(p.title || "").trim();
    if (!title || title.length > 120) errors.push(`${at}: title is required, at most 120 characters`);
    if (p.summary && String(p.summary).length > 200) errors.push(`${at}: summary is at most 200 characters`);
    if (p.file !== `${p.slug}.md`) errors.push(`${at}: file must be ${p.slug}.md`);
    const file = inside(dir, String(p.file || ""));
    let md = "";
    if (!file || !existsSync(file)) errors.push(`${at}: ${p.file} is missing`);
    else {
      const size = statSync(file).size;
      if (size > MAX_PAGE_BYTES) errors.push(`${at}: page is ${size} bytes, at most ${MAX_PAGE_BYTES}`);
      md = readFileSync(file, "utf8");
      if (!md.trim()) errors.push(`${at}: page is empty`);
      const secrets = scanText(`${title}\n${p.summary || ""}\n${md}`);
      if (secrets.length) errors.push(`${at}: looks like it contains a secret (${describe(secrets)}); remove it`);
      if (/[\u2013\u2014]/.test(md)) warnings.push(`${at}: uses an em or en dash`);
    }
    const images = Array.isArray(p.images) ? p.images : [];
    const listed = new Set();
    for (const img of images) {
      const full = inside(dir, String(img));
      if (!full || !String(img).startsWith("img/") || !IMAGE_EXT.has(extname(String(img)).toLowerCase())) {
        errors.push(`${at}: image ${img} must be a png, jpg or webp under img/`);
        continue;
      }
      if (!existsSync(full)) errors.push(`${at}: image ${img} is missing`);
      else if (statSync(full).size > MAX_IMAGE_BYTES) errors.push(`${at}: image ${img} is larger than 5 MB`);
      listed.add(String(img));
    }
    const used = new Set();
    for (const m of md.matchAll(IMAGE_REF)) {
      if (/^https?:\/\//i.test(m[2])) continue;
      used.add(m[2]);
      if (!listed.has(m[2])) errors.push(`${at}: the page shows ${m[2]}, which is not in its images list`);
    }
    for (const img of listed) if (!used.has(img)) warnings.push(`${at}: image ${img} is listed but not shown on the page`);
    if (p.kind === "walkthrough" && !listed.size) warnings.push(`${at}: a walkthrough without screenshots`);
    pages.push({ slug: p.slug, kind: p.kind, title, summary: String(p.summary || "").trim(), file: p.file, images: [...listed] });
  }
  return { ok: errors.length === 0, errors, warnings, pages };
}

/* ---------------- ClickUp ---------------- */

class HttpError extends Error {
  constructor(status, text) {
    super(`HTTP ${status}${text ? `: ${text}` : ""}`);
    this.status = status;
  }
}

async function call(fetchImpl, cfg, url, { method = "GET", body, form } = {}) {
  const res = await fetchImpl(url, {
    method,
    headers: { Authorization: cfg.token, Accept: "application/json", "User-Agent": "albert-runner", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: form || (body ? JSON.stringify(body) : undefined),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = "";
    try {
      const o = JSON.parse(text);
      msg = o.err || o.message || o.error || "";
    } catch {
      msg = text.slice(0, 120);
    }
    throw new HttpError(res.status, String(msg).slice(0, 160));
  }
  return text ? JSON.parse(text) : {};
}

const pageId = (res) => String(res?.id ?? res?.page?.id ?? res?.data?.id ?? "");

function pagesUrl(cfg, wiki) {
  return `${cfg.api}/api/v3/workspaces/${encodeURIComponent(wiki.workspace_id)}/docs/${encodeURIComponent(wiki.doc_id)}/pages`;
}

function pageLink(cfg, wiki, id) {
  return `${cfg.app}/${encodeURIComponent(wiki.workspace_id)}/v/dc/${encodeURIComponent(wiki.doc_id)}/${encodeURIComponent(id)}`;
}

async function ensureSection(cust, proj, kind, wiki, cfg, fetchImpl) {
  const known = W.readWiki(cust, proj).sections[kind];
  if (known) return known;
  const res = await call(fetchImpl, cfg, pagesUrl(cfg, wiki), {
    method: "POST",
    body: {
      name: SECTION_TITLES[kind],
      ...(wiki.parent_page_id ? { parent_page_id: wiki.parent_page_id } : {}),
      content: kind === "playbook" ? "Playbooks for this project, kept up to date by Amalia." : `Pages in this section are written and kept up to date by Amalia's documenter.`,
      content_format: "text/md",
    },
  });
  const id = pageId(res);
  if (!id) throw new Error(`ClickUp did not return an id for the ${SECTION_TITLES[kind]} section`);
  W.recordWikiSection(cust, proj, kind, id);
  return id;
}

// Screenshots: uploaded once per content hash to the assets task, then linked by URL.
async function uploadImage(full, wiki, cfg, fetchImpl, cache) {
  const bytes = readFileSync(full);
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  if (cache[hash]) return cache[hash];
  const ext = extname(full).toLowerCase();
  const type = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
  const form = new FormData();
  form.append("attachment", new Blob([bytes], { type }), basename(full));
  const res = await call(fetchImpl, cfg, `${cfg.api}/api/v2/task/${encodeURIComponent(wiki.assets_task_id)}/attachment`, { method: "POST", form });
  const url = String(res.url || res.attachment?.url || "");
  if (!/^https:\/\//.test(url)) throw new Error(`ClickUp did not return a link for ${basename(full)}`);
  cache[hash] = url;
  return url;
}

async function renderPage(dir, page, card, runId, wiki, cfg, fetchImpl, cache) {
  let md = readFileSync(join(dir, page.file), "utf8");
  const links = {};
  for (const img of page.images) {
    links[img] = wiki.assets_task_id ? await uploadImage(join(dir, img), wiki, cfg, fetchImpl, cache) : null;
  }
  md = md.replace(IMAGE_REF, (all, caption, ref) => {
    if (/^https?:\/\//i.test(ref)) return all;
    const url = links[ref];
    if (url) return `![${caption}](${url})`;
    return `> Screenshot: ${caption || basename(ref)} (not uploaded: choose an assets task under CONFIG > Integrations > Wiki)`;
  });
  const day = new Date().toISOString().slice(0, 10);
  return `${md.trimEnd()}\n\n---\n_Kept up to date by Amalia's documenter from card ${card.id} on ${day}._\n`;
}

/** Publish one run's pages. Returns { pages: [{slug, action, page_id, url}], warnings }. */
export async function publishRun(cust, proj, card, runId, { config = configFromEnv(), fetchImpl = globalThis.fetch } = {}) {
  const integ = W.readIntegrations(cust, proj);
  const wiki = integ.wiki;
  if (!wiki.enabled) throw new Error("the wiki is not turned on for this project");
  if (!wiki.workspace_id || !wiki.doc_id) throw new Error("set the ClickUp workspace id and Doc id under CONFIG > Integrations > Wiki");
  if (!config.token) throw new Error("CLICKUP_TOKEN is not set in the runner");
  const checked = checkRun(runId);
  if (!checked.ok) throw new Error(`the run's pages do not pass the check: ${checked.errors.slice(0, 3).join("; ")}`);
  const dir = docsDir(runId);
  const known = W.readWiki(cust, proj);
  const cache = { ...(known.assets || {}) };
  const out = [];
  for (const page of checked.pages) {
    const sectionId = await ensureSection(cust, proj, page.kind, wiki, config, fetchImpl);
    const content = await renderPage(dir, page, card, runId, wiki, config, fetchImpl, cache);
    const prev = known.pages[page.slug];
    let id = prev?.page_id || "";
    let action = "updated";
    const body = { name: page.title, sub_title: page.summary || undefined, content, content_format: "text/md" };
    if (id) {
      try {
        await call(fetchImpl, config, `${pagesUrl(config, wiki)}/${encodeURIComponent(id)}`, { method: "PUT", body: { ...body, content_edit_mode: "replace" } });
      } catch (e) {
        // deleted in ClickUp since: publish it again as a new page
        if (e.status !== 404) throw e;
        id = "";
      }
    }
    if (!id) {
      const res = await call(fetchImpl, config, pagesUrl(config, wiki), { method: "POST", body: { ...body, parent_page_id: sectionId } });
      id = pageId(res);
      if (!id) throw new Error(`ClickUp did not return an id for ${page.title}`);
      action = "created";
    }
    const url = pageLink(config, wiki, id);
    W.recordWikiPage(cust, proj, page.slug, {
      kind: page.kind, title: page.title, page_id: id, url, published_at: new Date().toISOString(), run: runId, card: card.id,
      hash: createHash("sha256").update(content).digest("hex").slice(0, 12),
    }, readFileSync(join(dir, page.file), "utf8"));
    out.push({ slug: page.slug, kind: page.kind, title: page.title, action, page_id: id, url });
  }
  if (Object.keys(cache).length) {
    const f = join(W.projectDir(cust, proj), "wiki.json");
    writeJsonAtomic(f, { ...readJsonOr(f, {}), assets: cache });
  }
  return { pages: out, warnings: checked.warnings, screenshots_uploaded: !!wiki.assets_task_id };
}

/** Done cards whose last run left pages that are not published yet. */
export function pendingPublishes(now = Date.now()) {
  const out = [];
  for (const p of W.loadWorkspace().projects) {
    if (!W.readIntegrations(p.customer, p.id).wiki.enabled) continue;
    let board;
    try {
      board = W.readBoard(p.customer, p.id);
    } catch {
      continue;
    }
    for (const c of board.cards) {
      const runId = (c.run_ids || []).slice(-1)[0];
      if (c.column !== "done" || !runId) continue;
      const dir = docsDir(runId);
      if (!existsSync(join(dir, "manifest.json")) || existsSync(join(dir, "published.json"))) continue;
      const fail = readJsonOr(join(dir, "publish-error.json"), null);
      if (fail && (fail.attempts >= MAX_ATTEMPTS || now - Date.parse(fail.at) < RETRY_MS)) continue;
      out.push({ customer: p.customer, project: p.id, card: c, runId, attempts: fail?.attempts || 0 });
    }
  }
  return out;
}

/** Called every dispatcher tick: publish what is due, record the outcome on card and run. */
export async function publishDue({ config = configFromEnv(), fetchImpl = globalThis.fetch, now = Date.now(), log = () => {} } = {}) {
  const done = [];
  for (const x of pendingPublishes(now)) {
    const { customer, project, card, runId } = x;
    const dir = docsDir(runId);
    try {
      const res = await publishRun(customer, project, card, runId, { config, fetchImpl });
      writeJsonAtomic(join(dir, "published.json"), { at: new Date(now).toISOString(), ...res });
      const lines = res.pages.map((pg) => `${pg.action === "created" ? "New" : "Updated"}: ${pg.title} ${pg.url}`);
      W.addCardNote(customer, project, card.id, `Published to the wiki:\n${lines.join("\n")}`, { by: "dispatcher" });
      appendRunEvent(runId, {
        type: "docs.published", actor: "loop-documenter", target: "wiki",
        summary: `${res.pages.length} wiki page${res.pages.length === 1 ? "" : "s"} published: ${res.pages.map((pg) => pg.title).join(", ")}`.slice(0, 400),
        data: { pages: res.pages.map(({ slug, action, url, kind }) => ({ slug, action, url, kind })) },
      });
      W.recordPublish(customer, project, { ok: true, card: card.id, run: runId, pages: res.pages.length });
      log(`${customer}/${project} ${card.id}: published ${res.pages.length} wiki pages`);
      done.push({ customer, project, card: card.id, ok: true, pages: res.pages });
    } catch (e) {
      const attempts = x.attempts + 1;
      writeJsonAtomic(join(dir, "publish-error.json"), { at: new Date(now).toISOString(), attempts, error: e.message });
      W.recordPublish(customer, project, { ok: false, card: card.id, run: runId, error: e.message, attempts, gave_up: attempts >= MAX_ATTEMPTS });
      if (attempts >= MAX_ATTEMPTS) {
        try {
          W.addCardNote(customer, project, card.id, `Could not publish to the wiki after ${attempts} tries: ${e.message}. Fix the wiki settings, then press PUBLISH AGAIN under CONFIG > Integrations > Wiki.`, { by: "dispatcher" });
        } catch {
          // the card may be gone
        }
      }
      log(`${customer}/${project} ${card.id}: wiki publish failed (${attempts}/${MAX_ATTEMPTS}): ${e.message}`);
      done.push({ customer, project, card: card.id, ok: false, error: e.message });
    }
  }
  return done;
}

/** Forget a failed publish so the next tick tries again (PUBLISH AGAIN in the console). */
export function retryPublish(cust, proj, cardId) {
  const card = W.getCard(cust, proj, cardId);
  if (!card) throw new Error(`no such card ${cardId}`);
  const runId = (card.run_ids || []).slice(-1)[0];
  if (!runId || !existsSync(join(docsDir(runId), "manifest.json"))) throw new Error(`${cardId} has no wiki pages to publish`);
  writeJsonAtomic(join(docsDir(runId), "publish-error.json"), { at: new Date(0).toISOString(), attempts: 0, error: "retry requested" });
  return { card: cardId, run: runId };
}

/** Published pages and where their local copies are, for the documenter and the console. */
export function listPages(cust, proj) {
  const w = W.readWiki(cust, proj);
  return Object.entries(w.pages)
    .map(([slug, p]) => ({ slug, ...p, copy: existsSync(W.wikiCopyPath(cust, proj, slug)) ? W.wikiCopyPath(cust, proj, slug) : null }))
    .sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)));
}

/* ---------------- playbooks: one page each, plus the section page as their index ---------------- */

const JOB_NAMES = { curator: "Memory curator", playbooks: "Playbook drafter", "product-owner": "Product Owner replies" };

/** The Markdown page for one playbook (what you would read before running it). */
export function playbookMarkdown(pb) {
  const vars = (pb.variables || []).length
    ? (pb.variables || []).map((v) => `| \`{{${v.name}}}\` | ${v.label || v.name} | ${v.default ? `\`${v.default}\`` : ""} | ${v.required ? "yes" : "no"} |`)
    : null;
  return [
    pb.description ? `${pb.description}\n` : "",
    `**Status:** ${pb.status === "active" ? "Active" : pb.status === "archived" ? "Archived (kept for reference, not run any more)" : pb.status}  `,
    `**Role:** ${pb.role}${pb.model ? ` on ${pb.model}` : ""}  `,
    `**Made by:** ${pb.source === "self" ? "the team, from repeated requests" : pb.source === "starter" ? "Amalia's starter list" : "you"}${pb.evidence?.cards?.length ? ` (cards ${pb.evidence.cards.join(", ")})` : ""}  `,
    `**Schedule:** ${pb.schedule?.enabled ? `\`${pb.schedule.cron}\` (cron)` : "on request"}  `,
    `**Runs so far:** ${pb.runs || 0}${pb.last_run_at ? `, last on ${String(pb.last_run_at).slice(0, 10)}` : ""}`,
    "",
    "## Card title",
    "",
    pb.title,
    "",
    "## What the team does",
    "",
    pb.goal,
    "",
    pb.success_criteria ? `## Done when\n\n${pb.success_criteria}\n` : "",
    vars ? `## Values asked each time\n\n| Variable | Label | Default | Required |\n| --- | --- | --- | --- |\n${vars.join("\n")}\n` : "",
    `## Run it`,
    "",
    `In Amalia: CONFIG > PLAYBOOKS > ${pb.id} > RUN, or on the board with RUN PLAYBOOK, or ask the Project Manager in the chat ("run ${pb.id}").`,
    "",
    "---",
    `_${pb.id}, kept up to date by Amalia. Edit it in Amalia: changes made here are replaced the next time it changes there._`,
  ].filter((x) => x !== "").join("\n");
}

/** The section page: the list of playbooks and which background jobs run on local models. */
export function playbookIndexMarkdown(cust, proj, playbooks, pages, models = W.readModelSettings()) {
  const active = playbooks.filter((p) => p.status === "active");
  const archived = playbooks.filter((p) => p.status === "archived");
  const line = (pb) => `| ${pages[pb.id]?.url ? `[${pb.name}](${pages[pb.id].url})` : pb.name} | ${pb.role} | ${pb.schedule?.enabled ? `\`${pb.schedule.cron}\`` : "on request"} | ${pb.runs || 0} |`;
  const jobs = W.MODEL_JOBS.map((j) => {
    const r = models.jobs[j];
    const local = r.provider === "ollama" && models.ollama.enabled;
    return `| ${JOB_NAMES[j] || j} | ${local ? `local (${r.model || models.ollama.model})` : "Claude"} |`;
  });
  return [
    `Reusable requests for ${cust}/${proj}. Each playbook makes a card for the team; the team drafts new ones from requests you repeat, and they go live only when you keep them in Amalia.`,
    "",
    "## Active",
    "",
    active.length ? ["| Playbook | Role | Schedule | Runs |", "| --- | --- | --- | --- |", ...active.map(line)].join("\n") : "_None yet._",
    archived.length ? `\n## Archived\n\n${["| Playbook | Role | Schedule | Runs |", "| --- | --- | --- | --- |", ...archived.map(line)].join("\n")}` : "",
    "",
    "## Where Amalia's small jobs run",
    "",
    "| Job | Model |",
    "| --- | --- |",
    ...jobs,
    "",
    "Code work in runs always uses Claude. Local models run on your own machine through Ollama, so those jobs cost nothing and their text stays on your network.",
    "",
    "---",
    `_Kept up to date by Amalia on ${new Date().toISOString().slice(0, 10)}._`,
  ].filter((x) => x !== "").join("\n");
}

const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 12);

/** Publish changed playbook pages and the index for one project. Returns what it did. */
export async function publishPlaybooks(cust, proj, { config = configFromEnv(), fetchImpl = globalThis.fetch } = {}) {
  const wiki = W.readIntegrations(cust, proj).wiki;
  if (!wiki.enabled) throw new Error("the wiki is not turned on for this project");
  if (!wiki.workspace_id || !wiki.doc_id) throw new Error("set the ClickUp workspace id and Doc id under CONFIG > Integrations > Wiki");
  if (!config.token) throw new Error("CLICKUP_TOKEN is not set in the runner");
  const all = W.readPlaybooks(cust, proj).playbooks.filter((p) => p.status === "active" || p.status === "archived");
  const known = W.readWiki(cust, proj).playbooks;
  const sectionId = await ensureSection(cust, proj, "playbook", wiki, config, fetchImpl);
  const done = [];
  for (const pb of all) {
    const prev = known[pb.id];
    // An archived playbook that never had a page needs none.
    if (pb.status === "archived" && !prev?.page_id) continue;
    const content = playbookMarkdown(pb);
    const hash = sha(`${pb.name}\n${content}`);
    if (prev?.hash === hash && prev.page_id) continue;
    const body = { name: pb.status === "archived" ? `${pb.name} (archived)` : pb.name, sub_title: pb.description || undefined, content, content_format: "text/md" };
    let id = prev?.page_id || "";
    let action = "updated";
    if (id) {
      try {
        await call(fetchImpl, config, `${pagesUrl(config, wiki)}/${encodeURIComponent(id)}`, { method: "PUT", body: { ...body, content_edit_mode: "replace" } });
      } catch (e) {
        if (e.status !== 404) throw e;
        id = "";
      }
    }
    if (!id) {
      const res = await call(fetchImpl, config, pagesUrl(config, wiki), { method: "POST", body: { ...body, parent_page_id: sectionId } });
      id = pageId(res);
      if (!id) throw new Error(`ClickUp did not return an id for playbook ${pb.id}`);
      action = "created";
    }
    const url = pageLink(config, wiki, id);
    W.recordPlaybookPage(cust, proj, pb.id, { page_id: id, url, hash, published_at: new Date().toISOString(), name: pb.name });
    done.push({ id: pb.id, name: pb.name, action, url });
  }
  // The index lists every page, so it changes when any playbook, link or routing changes.
  const pages = W.readWiki(cust, proj).playbooks;
  const index = playbookIndexMarkdown(cust, proj, all, pages);
  const indexHash = sha(index.replace(/_Kept up to date by Amalia on [0-9-]+\._/, ""));
  const w = W.readWiki(cust, proj);
  if (w.playbook_index_hash !== indexHash) {
    await call(fetchImpl, config, `${pagesUrl(config, wiki)}/${encodeURIComponent(sectionId)}`, { method: "PUT", body: { name: SECTION_TITLES.playbook, content: index, content_format: "text/md", content_edit_mode: "replace" } });
    W.recordWikiState(cust, proj, { playbook_index_hash: indexHash });
    done.push({ id: "index", name: SECTION_TITLES.playbook, action: "updated", url: pageLink(config, wiki, sectionId) });
  }
  return done;
}

/** Every dispatcher tick: projects whose playbooks (or routing) changed since they were published. */
export async function publishPlaybooksDue({ config = configFromEnv(), fetchImpl = globalThis.fetch, now = Date.now(), log = () => {} } = {}) {
  const out = [];
  if (!config.token) return out;
  for (const p of W.loadWorkspace().projects) {
    const integ = W.readIntegrations(p.customer, p.id);
    if (!integ.wiki.enabled || !integ.wiki.workspace_id || !integ.wiki.doc_id) continue;
    const w = W.readWiki(p.customer, p.id);
    const fail = w.playbook_sync && w.playbook_sync.ok === false ? w.playbook_sync : null;
    const stamp = sha(JSON.stringify(W.readPlaybooks(p.customer, p.id).playbooks.map((x) => [x.id, x.status, x.updated_at, x.runs])) + JSON.stringify(W.readModelSettings().jobs) + W.readModelSettings().ollama.enabled);
    if (w.playbook_sync?.ok && w.playbook_sync.stamp === stamp) continue;
    if (fail && fail.stamp === stamp && (fail.attempts >= MAX_ATTEMPTS || now - Date.parse(fail.at) < RETRY_MS)) continue;
    try {
      const done = await publishPlaybooks(p.customer, p.id, { config, fetchImpl });
      W.recordWikiState(p.customer, p.id, { playbook_sync: { ok: true, at: new Date(now).toISOString(), stamp, pages: done.length } });
      if (done.length) log(`${p.customer}/${p.id}: ${done.length} playbook page(s) published`);
      out.push({ customer: p.customer, project: p.id, ok: true, pages: done });
    } catch (e) {
      const attempts = fail && fail.stamp === stamp ? (fail.attempts || 0) + 1 : 1;
      W.recordWikiState(p.customer, p.id, { playbook_sync: { ok: false, at: new Date(now).toISOString(), stamp, attempts, error: e.message.slice(0, 300), gave_up: attempts >= MAX_ATTEMPTS } });
      log(`${p.customer}/${p.id}: playbook pages not published (${attempts}/${MAX_ATTEMPTS}): ${e.message}`);
      out.push({ customer: p.customer, project: p.id, ok: false, error: e.message });
    }
  }
  return out;
}

/** PUBLISH AGAIN for playbooks: forget the failure so the next tick tries. */
export function retryPlaybooks(cust, proj) {
  W.recordWikiState(cust, proj, { playbook_sync: null });
  return { project: `${cust}/${proj}`, playbooks: true };
}

async function main(argv) {
  const [cmd, a, b, c] = argv;
  const flag = (n) => {
    const i = argv.indexOf(n);
    return i >= 0 ? argv[i + 1] : null;
  };
  if (cmd === "check" && a) {
    const r = checkRun(a);
    for (const e of r.errors) process.stdout.write(`ERROR  ${e}\n`);
    for (const w of r.warnings) process.stdout.write(`WARN   ${w}\n`);
    process.stdout.write(r.ok ? `OK: ${r.pages.length} page(s) ready to publish\n` : `FAILED: ${r.errors.length} error(s)\n`);
    process.exitCode = r.ok ? 0 : 1;
    return;
  }
  if (cmd === "pages" && a && b) {
    process.stdout.write(JSON.stringify(listPages(a, b), null, 2) + "\n");
    return;
  }
  if (cmd === "publish") {
    const res = await publishDue({ log: (m) => process.stderr.write(m + "\n") });
    process.stdout.write(JSON.stringify(res.filter((r) => !a || (r.customer === a && (!b || r.project === b))), null, 2) + "\n");
    return;
  }
  if (cmd === "playbooks" && a && b) {
    process.stdout.write(JSON.stringify(await publishPlaybooks(a, b), null, 2) + "\n");
    return;
  }
  if (cmd === "publish-run" && a && b && c) {
    const card = W.getCard(a, b, c);
    if (!card) throw new Error(`no such card ${c}`);
    const runId = flag("--run") || (card.run_ids || []).slice(-1)[0];
    if (!runId) throw new Error(`${c} has no run`);
    process.stdout.write(JSON.stringify(await publishRun(a, b, card, runId), null, 2) + "\n");
    return;
  }
  process.stderr.write("usage: node _wiki.mjs check <run-id> | pages <cust> <proj> | publish [<cust> <proj>] | publish-run <cust> <proj> <card-id> [--run <run-id>] | playbooks <cust> <proj>\n");
  process.exitCode = 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main(process.argv.slice(2)).catch((e) => {
    process.stderr.write(`${e.message}\n`);
    process.exitCode = 1;
  });
}
