# Renaming Albert: is "Amalia" the right name, and how to switch

Date: 2026-12-11. Status: phase 1 built (one setting changes the visible name); phases 2 to 4 are a plan.

## 1. The short answer

Amalia is a good name for a private tool, and switching to it is now one line in `.env`:

```
ALBERT_BRAND_NAME=Amalia
```

For anything public or commercial, check the name first. Two products in this space already use it
(section 2). This document is not legal advice. A trademark search with EUIPO and INPI (Portugal)
is the step that decides it.

## 2. What "Amalia" collides with

| Name in use | What it is | How close |
| --- | --- | --- |
| **AMALIA** (amalia-llm) | Portugal's national open large language model for European Portuguese. Built by a university consortium (IST, NOVA, INESC-ID and others), announced in November 2024 and launched for open use in 2026. On Hugging Face and GitHub. | Same field (AI), same country, same spelling. A Portuguese user who hears "Amalia" will think of the national model first. |
| **Amalia** (AlfaPeople, "Amalia Core") | A commercial agentic automation product. | Same category: AI agents that carry out work. The closest conflict for a product like this one. |

Sources:
[AMALIA on Wikipedia](https://en.wikipedia.org/wiki/Am%C3%A1lia_(LLM)),
[INESC-ID launch note](https://www.inesc-id.pt/amalia-was-officially-launched-and-is-now-ready-for-open-use/),
[AMALIA technical report](https://arxiv.org/abs/2603.26511),
[Portuguese government news](https://portugal.gov.pt/en/gc25/communication/news/llm-amalia-shows-portugals-potential),
[AMALIA-LLM on GitHub](https://github.com/AMALIA-LLM/AMALIA),
[AlfaPeople Amalia demo](https://alfapeople.com/amalia-ai-demo/).

What it has going for it:

- Portuguese, warm, and personal, the way "Albert" is a person rather than a product code.
- It keeps the same shape as today: a person's name with an acronym (A.M.A.L.I.A.), so the
  orchestrator can keep its arc-reactor core and its dotted label.
- A backronym fits if one is wanted: **A**utonomous **M**ulti-**A**gent **L**oop for
  **I**mplementation and **A**ssurance. Set it with `ALBERT_BRAND_EXPANSION`.

## 3. Alternatives, if the conflicts matter

A light search found no AI-agent product under these names. That is not a trademark search.

| Name | Meaning | Why it fits |
| --- | --- | --- |
| **Faina** | Portuguese for a crew's shared hard work (fishermen's "faina"). | It is literally a crew doing the job, which is what the agents are. Short, easy in English. |
| **Andorinha** | Swallow, the bird on Portuguese porcelain and balconies. | Friendly mascot potential for the world view. Harder to spell for non-Portuguese speakers. |
| ~~Colmeia~~ | Beehive. | Taken: ColmeIA is a Brazilian AI agent platform. |

Any of these works with the same setting: `ALBERT_BRAND_NAME=Faina` gives "FAINA CONSOLE" and
"F.A.I.N.A.".

## 4. The plan, in phases

The rule: change what people read first, and what software reads last, always with the old
spelling still accepted. Nothing in phase 1 or 2 can lose data.

### Phase 1: the visible name (built)

One setting, `ALBERT_BRAND_NAME` (or `AMALIA_BRAND_NAME`), read by `harness/runtime/_brand.mjs`.

| Where | Albert (default) | With `ALBERT_BRAND_NAME=Amalia` |
| --- | --- | --- |
| Browser tab and wordmark | ALBERT CONSOLE | AMALIA CONSOLE |
| Orchestrator label (graph, fleet, comms, world) | A.L.B.E.R.T. | A.M.A.L.I.A. |
| World titles | ALBERT WORLD | AMALIA WORLD |
| Home panel | INSTRUCT ALBERT | INSTRUCT AMALIA |
| Chat dock title | A.L.B.E.R.T. DIRECT LINE | A.M.A.L.I.A. DIRECT LINE |
| Email From name, subject prefix, digest | Albert, [Albert], "Albert daily summary" | Amalia, [Amalia], "Amalia daily summary" |
| Email subject tags | [albert acme/shop/C-5 k=...] | [amalia ...]; [albert ...] still accepted |

What does not change in phase 1, on purpose:

- The internal agent id `albert`: run events, looks and saved files are keyed by it.
- Environment variable names (`ALBERT_*`), the `/albert` command, the `albert` CLI, Docker image
  and volume names, the `X-Albert-Board` header, store folders.
- The Gmail plus address (`you+albert@gmail.com`). Change it yourself with `ALBERT_GMAIL_TAG=amalia`
  once no one is replying to older mail.
- The chat service (Chainlit) title and persona text.

### Phase 2: the chat and the docs

- Chat: title, welcome text and the concierge's "You are Albert" read the same setting.
- README and docs: say "Amalia (formerly Albert)" for one release, then just "Amalia".
- New screenshots in `previews/`.

### Phase 3: commands and identifiers, with aliases

- `/amalia` alongside `/albert`; an `amalia` CLI that is the same script.
- Every `ALBERT_*` variable also read as `AMALIA_*`, the new spelling first. `.env.example` switches
  to the new names; old `.env` files keep working.
- The console accepts `X-Amalia-Board` as well as `X-Albert-Board`.
- Docker images get new names (`amalia-console`, `amalia-runner`). **Volumes keep their names**:
  a renamed volume is an empty volume, and the run store and workspace live in them.

### Phase 4: the repository

- Rename `pagina-comum/albert` on GitHub. GitHub redirects the old URL for clones, pulls and links,
  as long as no new repository takes the old name.
- Drop the old aliases no sooner than two releases later, and only those that nothing still uses.

## 5. Risks

| Risk | Guard |
| --- | --- |
| Replies to mail sent before the switch stop matching a card. | Old `[albert ...]` tags are accepted forever; a test covers it (`test/brand.test.mjs`). |
| A renamed Docker volume looks like data loss. | Volumes are never renamed. |
| Mixed names confuse people during the switch. | Phase 1 is one setting, all visible places at once; phase 2 follows in the same release. |
| The name is someone else's mark. | Search before any public use (section 1). |

## 6. Try it

```
ALBERT_BRAND_NAME=Amalia node console/server.mjs
```

or put `ALBERT_BRAND_NAME=Amalia` in `.env` and run `docker compose up -d`. The world, built
on its own, takes `--brand=Amalia` (desktop) or `?brand=Amalia` (browser).
