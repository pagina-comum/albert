# The Amalia mark

![The mark](amalia-mark.svg)

A **swallow in flight under a small crown**. Amalia is a typical Portuguese name, and the
swallow (andorinha) is a Portuguese favourite: swallows come back every spring, as agents come
back to the work every wake. The crown is for Amalia herself, the queen of all the monsters
who runs the office (see the `queen` body in `world/README.md`).

It comes in two drawings, both in a 24-unit box:

| Drawing | File | Where |
|---|---|---|
| **Tile**: a white swallow and a gold crown on a rounded square running from blue `#1f6fff` to violet `#7a3cff` | `amalia-mark.svg` | console favicon (inline in `console/public/index.html`), Godot app icon `world/icon.svg`, office HUD title (`WorldBrand.draw_mark` in `world/scripts/brand.gd`, the same outline as polygons) |
| **Line**: the swallow's outline and the crown in 1.5-unit strokes with round caps and joins | `amalia-mark-line.svg` | console top bar, inline in `index.html` |

The line drawing is made to sit with the console's rail icons: the same box, the same kind of
stroke, no fill. In the top bar the swallow takes the theme's accent (`--cyan-hi`) and the
crown its gold (`--gold`), so it follows the dark and light themes.

It does not portray any person and is not the logo of any existing product; it is drawn from
scratch.

With `ALBERT_BRAND_NAME` set to another name, the words change and the mark stays: it is the
product's mark, not a picture of the name.

![The tile and the line drawing on the dark and the light theme](../../previews/brand-mark.png)
