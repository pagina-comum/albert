# Amalia Office (the world/ project)

A live, animated view of the run store and the workspace, built with Godot 4.8. It opens on a
bird's-eye view of every team; click a room to walk into that team's office.

## Two views: all teams, and one team

**All teams** (the default). Every project of every customer is a room, grouped under its
customer. A room shows its team at their desks with their current mood, the project's floor,
a status badge, a tiny wall board of sticky notes (READY, DOING, YOU, DONE) and a ticker with
the team's latest line. Dashed lines run from the room's core to whoever is working now.

| Room badge | When |
|---|---|
| RUNNING | a run of this project is working |
| NEEDS YOU | a card or a run waits for your answer (the border pulses) |
| ASLEEP | a usage limit, or every run of the room is sleeping |
| BLOCKED | a card is blocked |
| PAUSED | the customer or the project is paused, or over budget (the room is hatched) |
| READY / IDLE | cards wait for the dispatcher / nothing to do |

The team in a room comes from, in order: agents in the project's live runs, agents the trace
saw in the last 20 minutes, the roles on its cards, and the Product Owner or Project Manager if
they touched the board. Each member's mood is worked out by the console (`/api/office`):
working with an open span, waiting on a checkpoint or a card that needs you, angry after a
recent FAIL or with a blocked card, happy after a recent PASS or a card done in the last two
hours, sleeping when the room is paused, over budget or limited. Hover an agent for what it is
doing; the legend top right counts every mood across the office.

**One team.** Click a room (or start with `--customer=acme --project=store`, or
`?customer=&project=` in a browser). The office shows only that team, desks packed side by
side, with a wall of windows (sky by day in the light theme, stars and a moon in the dark),
ceiling lights, plants and only the zones that have someone in them. `‹ ALL TEAMS`, ESC or
Backspace goes back. `--run=<id>` or `?run=` opens the room of that run.

- **The board on the wall** (left) is the project's real board, one lane per column: BACKLOG,
  READY, DOING, YOU, BLOCKED, DONE. Cards show their id, priority, title and role; a lane
  with more cards than fit pages with `<` and `+N` or the mouse wheel. Click a card to open
  it: its goal, the question it asks you, what it runs after and its last moves, with the
  actions a person may take from that column: START, PARK, BLOCK, UNBLOCK, ROLE (cycles the
  project's allowed roles), priority up, ANSWER, STEER or REOPEN.
- **The team chat** (bottom right) is the room's conversation: your messages, the product
  team's and the dispatcher's board moves, the agents' thoughts and PASS or FAIL verdicts.
  Press ENTER (or click the box) and write. The chips pick who it goes to: TEAM (a new card
  for the product team), `@role` (a card in that role; typing `@designer ...` works too),
  `ANSWER C-5` for a card that needs you, STEER or REOPEN from a card. The toggle at the
  right puts new cards on BACKLOG or straight on READY (START NOW). A packet flies from the
  chat to whoever the message is for. It writes through the console's own endpoints, so a
  console started without `--allow-board-writes` shows the chat READ ONLY.
- **The lounge** (bottom left): parquet, an azulejo rug, a sofa, an armchair and a beanbag,
  a coffee bar, a bookshelf, a foosball table and a floor lamp. An agent goes there when it
  has **no open cards** (none of its cards in backlog, ready, in progress, review, needs you
  or blocked; for the Product Owner, no message queued or being thought about) and is not
  working or waiting. Critics wait there until a producer calls them. Sleepy ones sit down or
  nap under a blanket, happy ones play foosball, idle ones sip coffee, read or scroll a
  phone, and an angry one with nothing left to fix cools off with a coffee. They leave a BRB
  note on their screen and hurry back when work arrives. The console decides who is on a
  break (`lounge` on each team member in `/api/office`) and the HUD counts them.

In the bird's-eye view each room has a lounge corner on its right with the same rule:
agents with no open cards stroll there from their desk and back.

Inside a team the layout is by class: the planner, the producers along the top, the critics on
the right, the maintainers at the bottom, the product team on the left, and the orchestrator as
the core in the middle, wearing the brand mark.

| What happens in the run store | What you see |
|---|---|
| a span starts (`producer.run`, `verify.run`, `gate.run`, ...) | a gold packet flies from the parent to the agent; it types at its desk with a spinner |
| a critic's span targets a task | the critic walks to the desk of the agent who produced that task |
| a span ends | a packet flies back (green ok, red fail, violet rate limited) and the agent stamps PASS or FAIL; a critic's verdict also lands on the desk of the work it judged |
| a `thought` event (telemetry `narrated`) | a speech bubble with the agent's one-line narration |
| `run.sleeping` or a store-wide usage limit | the office dims, Z z z, and a countdown to the reset |
| board changes | the HUD's board totals update |
| `chat.msg` / `chat.reply` | a packet between the YOU terminal (bottom left) and the core, with the message as a bubble |
| `pr.opened` | a gold packet lands on YOU: the pull request is yours to review |

Speech bubbles never sit on each other: a newer one takes the nearest spot that clears every
older bubble, every name label and the HUD panels, with a leader line back to its speaker.


In a team, Tab cycles which of its runs the HUD follows; click an agent to see its open spans and last thought.
T switches between the dark and the light theme.

## Looks, themes and floors

Every agent has a **look**: a body, eyes, something to wear, a style and a color (its class
color, a palette name or `#rrggbb`). Each agent ships with its own default, so the office is
readable at a glance.

- **Bodies.** Classic: classic, round, boxy, slim, drone, cat, owl, ghost. Monsters: blob,
  furball, horned, slime, octo, yeti, dino, mushroom, and queen: the queen of all the
  monsters, in a crimson ermine cape with a jewelled crown and a scepter. Amalia, the
  orchestrator, wears it by default and holds court in the core of every team room; the
  scepter's orb glows while she hands out work.
- **Eyes.** dots, visor, wide, sleepy, happy, mono, big, cyclops, googly.
- **Wears.** headset, cap, glasses, beret, hardhat, bowtie, crown, monocle, scarf, horns,
  bow, flower, partyhat, goggles, or none.
- **Style.** `soft` shades each shape as a lit form, with glossy eyes, blush, a contact
  shadow and squash and stretch while walking. `flat` is the original look.
- **Moods.** An agent grins after a PASS stamp, frowns after a FAIL and opens its mouth
  while busy, then relaxes after a few seconds.

- **Restyle in the world.** Click an agent: the panel has `< >` arrows for BODY, EYES, WEARS
  and COLOR, a STYLE toggle (soft or flat), plus RESET. Each click saves through the
  console, so the change shows in every open world and on the console's board.
  A read-only console answers "preview only".
- **Restyle in the console.** The LOOKS tab has one card per agent with the same choices.
- **Theme.** `--theme=light` on the desktop, `?theme=light` in a browser. Inside the console
  the world follows the console's DARK/LIGHT button live.
- **Floors.** The office floor is the focused run's project floor, or its customer's, or the
  default grid. Presets: grid, office, blueprint, night, garden, dots, plain, each with an
  optional tint, or an image from the workspace's `backgrounds/` folder. The HUD says which
  floor is showing and where it came from.

Every body, eye style, accessory and color on one floor, offline:

```
xvfb-run godot --path world --rendering-driver opengl3 -- --gallery --theme=light \
  --screenshot=/tmp/gallery.png --after=2
```

![Every look: bodies, eyes, accessories and colors](../previews/looks-gallery-dark.png)

### Moods

Every agent acts out what it is doing, in the world and on every avatar in the console:

| Mood | When | What you see |
|---|---|---|
| working | it holds an open span | types with both hands, the screen glows, code drifts up, a sweat drop now and then |
| sleeping | its run waits out a usage limit, or it has had nothing to do for 75 seconds | eyes shut, slow deep breaths, head lolls, Zs float up, a little snore |
| angry | a FAIL or BLOCKED verdict lands on its work (4.5 seconds) | scowl, red flush, a throbbing anger mark, steam, stamping its feet |
| happy | a PASS lands on its work (3 seconds) | hops with a squash on landing, "^ ^" eyes, grin, sparkles |
| waiting | its run is paused at a checkpoint for you | sways, a question mark bobs above its head |
| idle | none of the above | breathes and blinks |

New work wakes a sleeper and calms an angry agent.

On top of the moods: a walk cycle with footsteps and dust and a squash on landing; a pop and
an emote balloon (! working, ? waiting, z sleeping, a heart when happy, an anger mark when angry) on every mood change; confetti on PASS and
smoke on FAIL; an idea bulb and a lit keyboard while working; a stretch at an idle desk; and
one sticky note on the desk per open card (up to four). To see every mood side by side:

```
xvfb-run godot --path world --rendering-driver opengl3 -- --moods --moods-agent=loop-worker \
  --console=http://127.0.0.1:4400 --screenshot=/tmp/moods.png --after=3
```

In a browser, `/world/?moods=1` shows the same. The console's LOOKS tab has a MOODS strip for
any agent.

![One agent in every mood in the world](../previews/world-moods-dark.gif)

![The same moods on the console's avatars](../previews/moods-console-dark.gif)

The monsters up close, happy, busy and angry:

```
xvfb-run godot --path world --rendering-driver opengl3 -- --showcase --theme=dark \
  --screenshot=/tmp/monsters.png --after=2
```

![Eight monsters in the soft style](../previews/world-monsters-dark.png)

The queen with her crew:

```
xvfb-run godot --path world --rendering-driver opengl3 -- --court --theme=dark \
  --screenshot=/tmp/court.png --after=2
```

![Amalia, the queen of all the monsters, with her crew](../previews/queen-dark.png)

![The office on three floors (office, a project image, garden), dark and light](../previews/world-floors.png)

![Restyling the worker from the world](../previews/world-customiser.png)

## Previews

[`previews/world-highlights.png`](../previews/world-highlights.png) is six captioned moments of
one run. [`previews/world-preview.gif`](../previews/world-preview.gif) is that run at 2.5x, and
[`previews/world-run.mp4`](../previews/world-run.mp4) is the full 78 seconds.

![Six moments of one run: planning, parallel producers, a FAIL verdict, a chat steer, a usage-limit sleep and the pull request](../previews/world-highlights.png)

To see it yourself without a real run, point a console at any store and play the scripted run
into it. The world opens on whichever run is active:

```
node tools/world-scenario.mjs /tmp/demo-store --run run-demo --delay 5
node console/server.mjs --store /tmp/demo-store
```

The scenario writes only through the real `_emit.mjs` and `_inbox.mjs` CLIs, so it exercises
the same paths a live run does: planning, four producers with narration, a PASS and a FAIL,
an escalation to opus, a chat steer and reply, QA, a usage-limit sleep and resume, a re-verify,
code review, a skeptic, the pull request, cleanup and the scribe. `--speed 4` plays it faster.

## Where the data comes from

Only the Albert Console's own API: `/api/roster`, `/api/runs`, `/api/runs/<id>`,
`/api/runs/<id>/trace`, `/api/workspace`, `/api/dispatcher`, and the `/events` SSE stream. The
console never forwards prompt or response text, so neither can the world.

## Run it

- **In the console (OFFICE tab).** The Docker console image exports this project to the web and
  serves it at `/world/`. Without Docker, export it yourself with Godot 4.8. Only the web
  template is needed, and this fetches just that one file (about 10 MB) out of the 1.35 GB
  template archive:

  ```
  python3 tools/fetch-godot-web-template.py --version 4.8-stable \
          --out ~/.local/share/godot/export_templates/4.8.stable
  godot --headless --path world --export-release "Web" ../console/world/index.html
  ```

  On Windows the templates folder is `%APPDATA%\Godot\export_templates\4.8.stable`; on macOS
  `~/Library/Application Support/Godot/export_templates/4.8.stable`.

  The console serves `console/world/` automatically (or pass `--world <dir>`).

- **On the desktop.** Open `world/` in the Godot 4.8 editor and press Play. It connects to
  `http://127.0.0.1:4400`; pass another console with `-- --console=http://host:port`.

The web export is single-threaded (`variant/thread_support=false`), so it needs no
cross-origin isolation headers and runs inside the console's iframe as is.

## Headless checks

```
godot --headless --path world --import                     # parses every script
xvfb-run godot --path world --rendering-driver opengl3 -- \
  --console=http://127.0.0.1:4400 --screenshot=/tmp/world.png --after=4
```

`--screenshot` renders for `--after` seconds, saves one frame and quits; `--run=<run-id>` picks
the run the HUD follows (`?run=<run-id>` in a browser).
