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


## The mark: a white swallow in flight under a small crown, on a rounded tile that runs from
## cobalt to violet, the same drawing as docs/brand/amalia-mark.svg (a 24-unit box). The
## console's topbar uses the line version (amalia-mark-line.svg) to sit with its icons.
const TILE_FROM := Color("#1f6fff")
const TILE_TO := Color("#7a3cff")
const CROWN := Color("#ffd23f")
const TILE_BLUE := TILE_FROM # kept for callers that tint the edge
static var _swallow: PackedVector2Array = PackedVector2Array()


static func _cubic(out: PackedVector2Array, a: Vector2, b: Vector2, c: Vector2, d: Vector2) -> void:
	for i in range(1, 9):
		var t := i / 8.0
		var u := 1.0 - t
		out.append(a * u * u * u + b * 3.0 * u * u * t + c * 3.0 * u * t * t + d * t * t * t)


## The swallow's outline in the 24-unit box, closed (first point not repeated).
static func swallow() -> PackedVector2Array:
	if not _swallow.is_empty():
		return _swallow
	var p := PackedVector2Array()
	p.append(Vector2(12, 12.6))
	_cubic(p, Vector2(12, 12.6), Vector2(10.3, 10.7), Vector2(8, 9.9), Vector2(5, 10.4))
	_cubic(p, Vector2(5, 10.4), Vector2(7.1, 11.2), Vector2(9.4, 12.6), Vector2(10.9, 14.4))
	p.append(Vector2(10, 18.6))
	p.append(Vector2(12, 16.4))
	p.append(Vector2(14, 18.6))
	p.append(Vector2(13.1, 14.4))
	_cubic(p, Vector2(13.1, 14.4), Vector2(14.6, 12.6), Vector2(16.9, 11.2), Vector2(19, 10.4))
	_cubic(p, Vector2(19, 10.4), Vector2(16, 9.9), Vector2(13.7, 10.7), Vector2(12, 12.6))
	p.remove_at(p.size() - 1)
	_swallow = p
	return p


const CROWN_PTS := [Vector2(10.1, 8.4), Vector2(9.9, 5.6), Vector2(11.1, 6.7), Vector2(12, 5),
	Vector2(12.9, 6.7), Vector2(14.1, 5.6), Vector2(13.9, 8.4)]


## Draw the tile centred on c, side s pixels. A non-default edge draws a ring in that color
## around the tile (gold while the core works).
static func draw_mark(ci: CanvasItem, c: Vector2, s: float, edge: Color = TILE_BLUE, alpha: float = 1.0) -> void:
	var k := s / 24.0
	var o := c - Vector2(12, 12) * k
	# the rounded tile, its corners sampled, each point shaded along the diagonal
	var pts := PackedVector2Array()
	var cols := PackedColorArray()
	var rad := 6.5
	var corners := [[Vector2(23 - rad, 1 + rad), -PI / 2.0], [Vector2(23 - rad, 23 - rad), 0.0],
		[Vector2(1 + rad, 23 - rad), PI / 2.0], [Vector2(1 + rad, 1 + rad), PI]]
	for cn in corners:
		for i in 7:
			var a: float = float(cn[1]) + (PI / 2.0) * float(i) / 6.0
			var q: Vector2 = (cn[0] as Vector2) + Vector2(cos(a), sin(a)) * rad
			pts.append(o + q * k)
			cols.append(Color(TILE_FROM.lerp(TILE_TO, clampf((q.x + q.y) / 48.0, 0.0, 1.0)), alpha))
	ci.draw_polygon(pts, cols)
	if edge != TILE_BLUE:
		var ring := pts.duplicate()
		ring.append(pts[0])
		ci.draw_polyline(ring, Color(edge, alpha), maxf(1.5, k * 1.2), true)
	var sw := PackedVector2Array()
	for v in swallow():
		sw.append(o + v * k)
	ci.draw_colored_polygon(sw, Color(1, 1, 1, alpha))
	var cr := PackedVector2Array()
	for v in CROWN_PTS:
		cr.append(o + (v as Vector2) * k)
	ci.draw_colored_polygon(cr, Color(CROWN, alpha))
