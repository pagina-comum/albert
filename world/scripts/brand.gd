class_name WorldBrand
extends RefCounted
## The visible name. Set once at boot from --brand= (desktop) or ?brand= (the console's
## iframe passes the server's ALBERT_BRAND_NAME). The agent id stays "albert": events and
## looks are keyed by it.

static var name: String = "Amalia"
static var acronym: String = "A.M.A.L.I.A."


## Same rule as harness/runtime/_brand.mjs acronymOf: one short word becomes dotted capitals,
## anything longer stays as written, in capitals.
static func apply(n: String) -> void:
	var clean := n.strip_edges().left(24)
	if clean == "" or clean.to_lower() == "amalia":
		return
	# The 1.x name keeps its own acronym (ALBERT_BRAND_NAME=Albert).
	if clean.to_lower() == "albert":
		name = "Albert"
		acronym = "A.L.B.E.R.T."
		return
	name = clean
	var letters := ""
	for ch in clean:
		if ch != " " and ch != "." and ch != "-" and ch != "'" and ch != "&":
			letters += ch
	if clean.contains(" ") or letters.length() > 8 or letters == "":
		acronym = clean.to_upper()
	else:
		acronym = ".".join(letters.to_upper().split("")) + "."


static func title(suffix: String) -> String:
	return name.to_upper() + " OFFICE" + ("" if suffix == "" else "  :  " + suffix)


## The mark: a cobalt-on-cream azulejo tile with an andorinha (swallow) in flight, the same
## drawing as docs/brand/amalia-mark.svg (a 24-unit box). Built once, then scaled per call.
const TILE_CREAM := Color("#f6f1e6")
const TILE_BLUE := Color("#1f4fc9")
static var _swallow: PackedVector2Array = PackedVector2Array()


static func _quad(out: PackedVector2Array, a: Vector2, c: Vector2, b: Vector2) -> void:
	for i in range(1, 7):
		var t := i / 6.0
		out.append(a.lerp(c, t).lerp(c.lerp(b, t), t))


static func swallow() -> PackedVector2Array:
	if not _swallow.is_empty():
		return _swallow
	var p := PackedVector2Array()
	p.append(Vector2(12, 3.4))
	_quad(p, Vector2(12, 3.4), Vector2(13.3, 3.6), Vector2(13.25, 5.3))
	p.append(Vector2(13.4, 7.3))
	_quad(p, Vector2(13.4, 7.3), Vector2(17.8, 6.6), Vector2(21.4, 11.9))
	_quad(p, Vector2(21.4, 11.9), Vector2(17.1, 9.5), Vector2(13.5, 10.3))
	p.append(Vector2(13.1, 13.2))
	p.append(Vector2(16.6, 21))
	_quad(p, Vector2(16.6, 21), Vector2(14.3, 17.5), Vector2(12, 15.5))
	_quad(p, Vector2(12, 15.5), Vector2(9.7, 17.5), Vector2(7.4, 21))
	p.append(Vector2(10.9, 13.2))
	p.append(Vector2(10.5, 10.3))
	_quad(p, Vector2(10.5, 10.3), Vector2(6.9, 9.5), Vector2(2.6, 11.9))
	_quad(p, Vector2(2.6, 11.9), Vector2(6.2, 6.6), Vector2(10.6, 7.3))
	p.append(Vector2(10.75, 5.3))
	_quad(p, Vector2(10.75, 5.3), Vector2(10.7, 3.6), Vector2(12, 3.4))
	p.remove_at(p.size() - 1) # the last point repeats the first
	# In flight: tilted 32 degrees and a touch smaller, as in the SVG.
	var out := PackedVector2Array()
	for v in p:
		out.append(((v - Vector2(12, 12)) * 0.88).rotated(deg_to_rad(32.0)) + Vector2(0, 0.4))
	_swallow = out
	return out


## Draw the tile centred on c, side s pixels. edge tints the border (gold while the core works).
static func draw_mark(ci: CanvasItem, c: Vector2, s: float, edge: Color = TILE_BLUE, alpha: float = 1.0) -> void:
	var k := s / 24.0
	var half := s / 2.0 - k * 1.4
	var box := Rect2(c - Vector2(half, half), Vector2(half, half) * 2.0)
	var sb := StyleBoxFlat.new()
	sb.bg_color = Color(TILE_CREAM, alpha)
	sb.border_color = Color(edge, alpha)
	sb.set_border_width_all(maxi(1, int(round(k * 1.1))))
	sb.set_corner_radius_all(int(round(k * 3.4)))
	sb.anti_aliasing = true
	ci.draw_style_box(sb, box)
	var blue := Color(TILE_BLUE, alpha)
	var inset := k * 2.4
	for corner in [Vector2(-1, -1), Vector2(1, -1), Vector2(1, 1), Vector2(-1, 1)]:
		var cc: Vector2 = c + Vector2(corner.x * (half - k * 0.0), corner.y * (half - k * 0.0))
		var start := atan2(-corner.y, -corner.x) - PI / 4.0
		ci.draw_arc(cc, k * 3.8, start, start + PI / 2.0, 10, blue, maxf(1.0, k * 0.7), true)
		ci.draw_circle(c + Vector2(corner.x * (half - inset), corner.y * (half - inset)), k * 0.6, blue)
	var pts := PackedVector2Array()
	for v in swallow():
		pts.append(c + v * k)
	ci.draw_colored_polygon(pts, blue)
