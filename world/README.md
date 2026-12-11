# Albert World

A live, animated view of the Albert run store, built with Godot 4.8. Every agent sits at a desk
in an office laid out by class: the planner, the producers along the top, the critics on the
right, the maintainers at the bottom, and A.L.B.E.R.T. as the core in the middle.

| What happens in the run store | What you see |
|---|---|
| a span starts (`producer.run`, `verify.run`, `gate.run`, ...) | a gold packet flies from the parent to the agent; it types at its desk with a spinner |
| a critic's span targets a task | the critic walks to the desk of the agent who produced that task |
| a span ends | a packet flies back (green ok, red fail, violet rate limited) and the agent stamps PASS or FAIL |
| a `thought` event (telemetry `narrated`) | a speech bubble with the agent's one-line narration |
| `run.sleeping` or a store-wide usage limit | the office dims, Z z z, and a countdown to the reset |
| board changes | the HUD's board totals update |

Tab cycles which run the HUD follows; click an agent to see its open spans and last thought.

## Where the data comes from

Only the Albert Console's own API: `/api/roster`, `/api/runs`, `/api/runs/<id>`,
`/api/runs/<id>/trace`, `/api/workspace`, `/api/dispatcher`, and the `/events` SSE stream. The
console never forwards prompt or response text, so neither can the world.

## Run it

- **In the console (WORLD tab).** The Docker console image exports this project to the web and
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
the run the HUD follows.
