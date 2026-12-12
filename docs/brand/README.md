# The Amalia mark

![The mark](amalia-mark.svg)

Amalia is a typical Portuguese name, so the mark is Portuguese too: an **azulejo**, the
painted tile of Portuguese walls, cobalt blue on cream, with an **andorinha** (a swallow) in
flight. Swallows come back every spring; agents come back to the work every wake. The corner
arcs and dots are the classic azulejo corner motif, so tiles placed side by side would join
into one pattern.

It does not portray any person. It is not the logo of any existing product or of the
Bordallo Pinheiro swallow ceramics; it is drawn from scratch in a 24-unit box.

| Use | Where |
|---|---|
| Console topbar and favicon | `console/public/index.html` (inline, same drawing) |
| Godot app icon | `world/icon.svg` |
| Office HUD title and the orchestrator core | `WorldBrand.draw_mark` in `world/scripts/brand.gd` (the same outline as polygons) |
| Source | `amalia-mark.svg` |

Colors: cobalt `#1f4fc9`, cream `#f6f1e6`. The tile keeps its own colors on both themes; in
the office the core's tile border turns gold while the orchestrator is dispatching.

With `ALBERT_BRAND_NAME` set to another name, the words change and the tile stays: it is the
product's mark, not a picture of the name.
