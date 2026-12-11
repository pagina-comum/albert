class_name AgentBot
extends Node2D
## One agent in the office. Drawn in code: a small robot at a desk whose look follows its
## state. Idle agents breathe; working agents type with a glowing screen; critics walk over
## to the desk of the agent whose work they are checking; thoughts appear as speech bubbles;
## a finished span drops a PASS or FAIL stamp.

enum State { IDLE, WORKING, WALKING }

const FONT_SIZE := 13
const BUBBLE_SECONDS := 9.0
const STAMP_SECONDS := 4.0
const WALK_SPEED := 260.0
const WALK_MAX_SECONDS := 0.9

var agent_name: String = ""
var display_name: String = ""
var agent_class: String = "producer"
var model: String = ""
var color: Color = Color(0.13, 0.83, 0.93)
## The class color the look's "class" color falls back to.
var class_color: Color = Color(0.13, 0.83, 0.93)
## The look (see harness/runtime/_looks.mjs for the catalog the console validates against).
var look_body: String = "classic"
var look_eyes: String = "dots"
var look_accessory: String = "none"
var look_color: String = "class"
## Drawn at full color even when idle (the looks gallery and the console's previews).
var awake: bool = false
var home: Vector2 = Vector2.ZERO
var desk_size: Vector2 = Vector2(110, 26)

## Top-row agents speak below their desk so bubbles never run into the HUD; neighbours are
## staggered vertically so two of them talking at once stay readable.
var bubble_below: bool = false
var bubble_stagger: float = 0.0
## Set by the world each frame so bubbles that would land on each other (or on a name
## label) are nudged apart; the tip stays on the speaker and a leader line bridges the gap.
var bubble_shift: Vector2 = Vector2.ZERO
var bubble_since: float = 0.0
var _bubble_base: Rect2 = Rect2()

var state: State = State.IDLE
var open_spans: Dictionary = {} # span_id -> {"summary": String, "target": String, "since": float}
var last_thought: String = ""

var _t: float = 0.0
var _walk_target: Vector2 = Vector2.ZERO
var _walk_speed: float = WALK_SPEED
var _bubble: String = ""
var _bubble_until: float = 0.0
var _stamp: String = ""
var _stamp_color: Color = Color.WHITE
var _stamp_until: float = 0.0
var _hover: bool = false


func setup(name_: String, class_: String, model_: String, color_: Color, home_: Vector2) -> void:
	agent_name = name_
	display_name = "A.L.B.E.R.T." if name_ == "albert" else name_.trim_prefix("loop-")
	agent_class = class_
	model = model_
	color = color_
	class_color = color_
	home = home_
	position = home_
	_walk_target = home_
	_t = randf() * 10.0


func _process(delta: float) -> void:
	_t += delta
	var dest := _walk_target
	if position.distance_to(dest) > 2.0:
		state = State.WALKING
		position = position.move_toward(dest, _walk_speed * delta)
	else:
		position = dest
		state = State.WORKING if not open_spans.is_empty() else State.IDLE
	var mouse := get_local_mouse_position()
	_hover = Rect2(Vector2(-45, -60), Vector2(90, 110)).has_point(mouse)
	queue_redraw()


# ---------------------------------------------------------------- events

## Long walks speed up so a critic always arrives within WALK_MAX_SECONDS: a review that ends
## while the reviewer is still crossing the room would stamp its verdict at the wrong desk.
func _walk_to(dest: Vector2) -> void:
	_walk_target = dest
	_walk_speed = maxf(WALK_SPEED, position.distance_to(dest) / WALK_MAX_SECONDS)


func begin_span(span_id: String, summary: String, target: String, walk_to: Variant = null) -> void:
	open_spans[span_id] = {"summary": summary, "target": target, "since": Time.get_unix_time_from_system()}
	if walk_to is Vector2:
		_walk_to(walk_to + Vector2(70, 10))


func end_span(span_id: String, status: String) -> void:
	open_spans.erase(span_id)
	if open_spans.is_empty():
		_walk_to(home)
	if status == "ok":
		stamp("PASS", Color(0.18, 0.84, 0.48))
	elif status == "rate_limited":
		stamp("ZZZ", Color(0.69, 0.48, 1.0))
	elif status != "":
		stamp(status.to_upper(), Color(1.0, 0.36, 0.36))


## Applies a look dict from /api/looks; unknown values fall back to the classic robot.
func set_look(look: Dictionary) -> void:
	look_body = String(look.get("body", look_body))
	look_eyes = String(look.get("eyes", look_eyes))
	look_accessory = String(look.get("accessory", look_accessory))
	look_color = String(look.get("color", look_color))
	color = WorldPalette.look_color(look_color, class_color)


func look() -> Dictionary:
	return {"body": look_body, "eyes": look_eyes, "accessory": look_accessory, "color": look_color}


func has_bubble() -> bool:
	return _bubble != "" and _t <= _bubble_until and _bubble_base.size.x > 0.0


## The bubble where it would sit unshifted, in world coordinates (one frame old).
func bubble_rect() -> Rect2:
	return Rect2(position + _bubble_base.position, _bubble_base.size)


## Where this agent's name and model are printed, in world coordinates.
func label_rect() -> Rect2:
	return Rect2(home + Vector2(-60, 30), Vector2(120, 30))


## The robot's body and monitor where it stands now (it may be visiting another desk).
func body_rect() -> Rect2:
	return Rect2(position + Vector2(-22, -56), Vector2(80, 58))


func say(text: String) -> void:
	last_thought = text
	_bubble = text
	_bubble_until = _t + BUBBLE_SECONDS
	bubble_since = Time.get_ticks_msec() / 1000.0


func stamp(text: String, col: Color) -> void:
	_stamp = text
	_stamp_color = col
	_stamp_until = _t + STAMP_SECONDS


func clear_spans() -> void:
	open_spans.clear()
	_walk_target = home


func is_busy() -> bool:
	return not open_spans.is_empty()


func current_summary() -> String:
	for k in open_spans:
		return String(open_spans[k]["summary"])
	return ""


# ---------------------------------------------------------------- drawing

func _draw() -> void:
	var font := ThemeDB.fallback_font
	var busy := is_busy()
	var bob := sin(_t * (6.0 if busy else 1.6)) * (1.5 if busy else 2.5)
	var base := WorldPalette.ink(color)
	var body_col := base if busy or awake else (base.darkened(0.45) if not WorldPalette.light else base.lightened(0.25))
	if agent_name == "albert":
		_draw_core(font, busy)
		return

	# The robot sits behind its desk: body first, then the desk over its lower half, then
	# the monitor beside it. The desk is drawn relative to home so it stays put when the
	# agent walks over to another desk.
	var at_desk := home - position
	var c := Vector2(0, -30 + bob)
	if _hover:
		draw_circle(c + Vector2(0, 10), 36, Color(base, 0.10))
	var blink := 1.0 if fmod(_t, 4.3) > 0.12 else 0.2
	var f := _draw_body(c, body_col, busy)
	var h: Vector2 = f["head"]
	var r: float = f["r"]
	if not f.get("no_antenna", false):
		draw_line(h + Vector2(0, -r), h + Vector2(0, -r - 7), body_col, 2.0)
		draw_circle(h + Vector2(0, -r - 8), 3, WorldPalette.gold() if busy else body_col)
	_draw_eyes(h, r, blink, body_col)
	_draw_accessory(h, r, float(f["neck"]), body_col)
	var typing := busy and state != State.WALKING
	if typing:
		var hand := sin(_t * 18.0) * 3.0
		var sh := Vector2(h.x, float(f["neck"]))
		draw_line(sh + Vector2(-13, 2), sh + Vector2(-19, 16 + hand), body_col, 3.0)
		draw_line(sh + Vector2(13, 2), sh + Vector2(19, 16 - hand), body_col, 3.0)
		var a := _t * 4.0
		draw_arc(h, r + 6, a, a + 2.0, 16, Color(WorldPalette.gold(), 0.9), 2.0)
	var desk := Rect2(at_desk + Vector2(-desk_size.x / 2.0, -2), desk_size)
	draw_rect(desk, WorldPalette.desk_fill())
	draw_rect(desk, Color(base, 0.45 if WorldPalette.light else 0.35), false, 1.0)
	var mon := Rect2(at_desk + Vector2(24, -24), Vector2(30, 21))
	var glow := 0.2 + (0.5 + 0.2 * sin(_t * 9.0) if typing else 0.0)
	draw_rect(mon, Color(base, glow))
	draw_rect(mon, Color(base, 0.8), false, 1.0)
	draw_line(at_desk + Vector2(39, -3), at_desk + Vector2(39, -1), Color(base, 0.8), 2.0)

	# name and model
	draw_string(font, at_desk + Vector2(-60, 42), display_name, HORIZONTAL_ALIGNMENT_CENTER, 120, FONT_SIZE, Color(base, 0.95))
	if model != "":
		draw_string(font, at_desk + Vector2(-60, 55), model.to_upper(), HORIZONTAL_ALIGNMENT_CENTER, 120, 10, WorldPalette.dim())

	_draw_bubble(font, c)
	_draw_stamp(font, c)


# ---------------------------------------------------------------- looks

## Draws the silhouette and returns where the face goes: head center, head radius, neck y,
## and whether the body brings its own topper instead of the antenna.
func _draw_body(c: Vector2, col: Color, busy: bool) -> Dictionary:
	var shade := col.darkened(0.3)
	match look_body:
		"round":
			draw_circle(c + Vector2(0, 10), 19, col)
			draw_circle(c + Vector2(-8, 28), 4, shade)
			draw_circle(c + Vector2(8, 28), 4, shade)
			return {"head": c + Vector2(0, 4), "r": 16.0, "neck": c.y + 20}
		"boxy":
			draw_rect(Rect2(c + Vector2(-17, 9), Vector2(34, 25)), col)
			draw_rect(Rect2(c + Vector2(-15, -14), Vector2(30, 24)), col)
			draw_rect(Rect2(c + Vector2(-19, -7), Vector2(4, 9)), shade)
			draw_rect(Rect2(c + Vector2(15, -7), Vector2(4, 9)), shade)
			draw_rect(Rect2(c + Vector2(-6, 15), Vector2(12, 8)), shade)
			return {"head": c + Vector2(0, -2), "r": 14.0, "neck": c.y + 10}
		"slim":
			draw_circle(c + Vector2(0, -6), 10, col)
			draw_rect(Rect2(c + Vector2(-10, -6), Vector2(20, 40)), col)
			draw_line(c + Vector2(-10, 12), c + Vector2(10, 12), shade, 2.0)
			return {"head": c + Vector2(0, -4), "r": 10.0, "neck": c.y + 8}
		"drone":
			var hv := c + Vector2(0, sin(_t * 3.0) * 3.0 - 4)
			draw_circle(hv, 15, col)
			draw_rect(Rect2(hv + Vector2(-20, -1), Vector2(40, 4)), shade)
			draw_line(hv + Vector2(0, -15), hv + Vector2(0, -21), shade, 2.0)
			var px := cos(_t * (24.0 if busy else 9.0)) * 15.0
			draw_line(hv + Vector2(-px, -22), hv + Vector2(px, -22), col.lightened(0.25), 2.5)
			draw_circle(hv + Vector2(0, 19), 3.5 + sin(_t * 12.0), Color(WorldPalette.gold(), 0.55 if busy else 0.2))
			return {"head": hv, "r": 15.0, "neck": hv.y + 15, "no_antenna": true}
		"cat":
			draw_rect(Rect2(c + Vector2(-12, 8), Vector2(24, 24)), col)
			draw_circle(c, 13, col)
			draw_colored_polygon(PackedVector2Array([c + Vector2(-13, -3), c + Vector2(-11, -21), c + Vector2(-2, -11)]), col)
			draw_colored_polygon(PackedVector2Array([c + Vector2(13, -3), c + Vector2(11, -21), c + Vector2(2, -11)]), col)
			draw_colored_polygon(PackedVector2Array([c + Vector2(-10, -6), c + Vector2(-10, -16), c + Vector2(-5, -10)]), col.lightened(0.3))
			draw_colored_polygon(PackedVector2Array([c + Vector2(10, -6), c + Vector2(10, -16), c + Vector2(5, -10)]), col.lightened(0.3))
			var sway := sin(_t * 2.5) * 0.4
			draw_arc(c + Vector2(20, 20), 9, PI * 0.5 + sway, PI * 1.7 + sway, 12, col, 3.0)
			draw_line(c + Vector2(-4, 5), c + Vector2(-14, 4), shade, 1.0)
			draw_line(c + Vector2(4, 5), c + Vector2(14, 4), shade, 1.0)
			return {"head": c, "r": 13.0, "neck": c.y + 12, "no_antenna": true}
		"owl":
			draw_circle(c + Vector2(0, 8), 18, col)
			draw_circle(c + Vector2(0, 15), 11, col.lightened(0.28))
			draw_colored_polygon(PackedVector2Array([c + Vector2(-15, -4), c + Vector2(-13, -16), c + Vector2(-6, -9)]), col)
			draw_colored_polygon(PackedVector2Array([c + Vector2(15, -4), c + Vector2(13, -16), c + Vector2(6, -9)]), col)
			draw_colored_polygon(PackedVector2Array([c + Vector2(-3, 3), c + Vector2(3, 3), c + Vector2(0, 8)]), WorldPalette.gold())
			return {"head": c + Vector2(0, -1), "r": 15.0, "neck": c.y + 16, "no_antenna": true}
		"ghost":
			var g := c + Vector2(0, sin(_t * 2.0) * 2.5)
			var pts := PackedVector2Array()
			for i in 13:
				var a := PI + PI * float(i) / 12.0
				pts.append(g + Vector2(cos(a), sin(a)) * 14.0)
			for i in 7:
				var x := 14.0 - float(i) * 28.0 / 6.0
				var y := 28.0 + (4.0 if i % 2 == 0 else -1.0) + sin(_t * 4.0 + float(i)) * 1.5
				pts.append(g + Vector2(x, y))
			draw_colored_polygon(pts, Color(col, 0.92))
			return {"head": g + Vector2(0, 2), "r": 14.0, "neck": g.y + 14, "no_antenna": true}
		_:
			draw_rect(Rect2(c + Vector2(-13, 6), Vector2(26, 26)), col)
			draw_circle(c, 13, col)
			return {"head": c, "r": 13.0, "neck": c.y + 12}


func _draw_eyes(h: Vector2, r: float, blink: float, col: Color) -> void:
	var e := WorldPalette.eye()
	var d := r * 0.42
	var white := Color(1, 1, 1, 0.95)
	match look_eyes:
		"visor":
			draw_rect(Rect2(h + Vector2(-r * 0.72, -4), Vector2(r * 1.44, 7)), e)
			var x := sin(_t * 3.0) * r * 0.5
			draw_circle(h + Vector2(x, -0.5), 2.2, Color(1.0, 0.36, 0.36) if is_busy() else col.lightened(0.5))
		"wide":
			for s in [-1.0, 1.0]:
				draw_circle(h + Vector2(s * d, -1), 4.6, white)
				draw_circle(h + Vector2(s * d + sin(_t * 0.7) * 1.2, -1), 2.3 * maxf(blink, 0.4), e)
		"sleepy":
			for s in [-1.0, 1.0]:
				draw_line(h + Vector2(s * d - 3.5, 0), h + Vector2(s * d + 3.5, 0), e, 2.0)
				draw_line(h + Vector2(s * d - 3.5, -2.5), h + Vector2(s * d + 3.5, -2.5), Color(e, 0.35), 1.0)
		"happy":
			for s in [-1.0, 1.0]:
				draw_arc(h + Vector2(s * d, 1), 3.5, PI, TAU, 10, e, 2.0)
		"mono":
			draw_circle(h + Vector2(0, -1), 6.0, white)
			draw_circle(h + Vector2(sin(_t * 0.9) * 1.5, -1), 3.0 * maxf(blink, 0.3), e)
		_:
			draw_rect(Rect2(h + Vector2(-d - 2, -3), Vector2(4, 5 * blink)), e)
			draw_rect(Rect2(h + Vector2(d - 2, -3), Vector2(4, 5 * blink)), e)


func _semi(center: Vector2, radius: float) -> PackedVector2Array:
	var pts := PackedVector2Array()
	for i in 13:
		var a := PI + PI * float(i) / 12.0
		pts.append(center + Vector2(cos(a), sin(a)) * radius)
	return pts


func _draw_accessory(h: Vector2, r: float, neck: float, col: Color) -> void:
	var ink := WorldPalette.eye()
	var red := Color("#e5484d")
	var gold := Color("#f2c230")
	var d := r * 0.42
	match look_accessory:
		"headset":
			draw_arc(h, r + 3, PI * 1.08, PI * 1.92, 16, ink, 3.0)
			draw_rect(Rect2(h + Vector2(-r - 5, -5), Vector2(6, 11)), ink)
			draw_rect(Rect2(h + Vector2(r - 1, -5), Vector2(6, 11)), ink)
			draw_line(h + Vector2(r + 1, 5), h + Vector2(r * 0.4, r * 0.75), ink, 1.5)
			draw_circle(h + Vector2(r * 0.4, r * 0.75), 2.2, ink)
		"cap":
			var cc := red if not col.is_equal_approx(red) else Color("#4c9dff")
			draw_colored_polygon(_semi(h + Vector2(0, -r * 0.3), r + 1), cc)
			draw_rect(Rect2(h + Vector2(0, -r * 0.34), Vector2(r + 10, 3.5)), cc.darkened(0.2))
		"glasses":
			for s in [-1.0, 1.0]:
				draw_arc(h + Vector2(s * d, -1), 5.0, 0, TAU, 16, ink, 1.6)
			draw_line(h + Vector2(-d + 5, -1), h + Vector2(d - 5, -1), ink, 1.6)
		"beret":
			var bc := Color("#3a2f5b") if not WorldPalette.light else Color("#5a4a8b")
			var pts := PackedVector2Array()
			for i in 20:
				var a := TAU * float(i) / 20.0
				pts.append(h + Vector2(-2, -r * 0.82) + Vector2(cos(a) * r * 1.02, sin(a) * r * 0.38).rotated(-0.18))
			draw_colored_polygon(pts, bc)
			draw_circle(h + Vector2(-1, -r * 1.22), 2.2, bc)
		"hardhat":
			draw_colored_polygon(_semi(h + Vector2(0, -r * 0.22), r + 2), gold)
			draw_rect(Rect2(h + Vector2(-r - 5, -r * 0.26), Vector2(2 * r + 10, 3.5)), gold.darkened(0.15))
			draw_line(h + Vector2(0, -r * 0.22 - r - 1), h + Vector2(0, -r * 0.3), gold.darkened(0.25), 2.0)
		"bowtie":
			var n := Vector2(h.x, neck + 2)
			draw_colored_polygon(PackedVector2Array([n, n + Vector2(-8, -5), n + Vector2(-8, 5)]), red)
			draw_colored_polygon(PackedVector2Array([n, n + Vector2(8, -5), n + Vector2(8, 5)]), red)
			draw_circle(n, 2.4, red.darkened(0.25))
		"crown":
			var y := h.y - r + 1
			var pts2 := PackedVector2Array([
				Vector2(h.x - 10, y), Vector2(h.x - 11, y - 10), Vector2(h.x - 5, y - 4), Vector2(h.x, y - 12),
				Vector2(h.x + 5, y - 4), Vector2(h.x + 11, y - 10), Vector2(h.x + 10, y)])
			draw_colored_polygon(pts2, gold)
			draw_circle(Vector2(h.x, y - 12), 1.8, red)
		"monocle":
			draw_arc(h + Vector2(d, -1), 5.5, 0, TAU, 16, gold, 1.8)
			draw_line(h + Vector2(d + 4, 3), h + Vector2(r * 0.7, r + 6), Color(gold, 0.8), 1.0)
		"scarf":
			var sc := Color.from_hsv(fmod(col.h + 0.5, 1.0), 0.65, 0.88)
			draw_rect(Rect2(Vector2(h.x - r * 0.95, neck - 2), Vector2(r * 1.9, 6)), sc)
			draw_rect(Rect2(Vector2(h.x + r * 0.25, neck + 2), Vector2(5, 13)), sc.darkened(0.1))


func _draw_core(font: Font, busy: bool) -> void:
	var r := 46.0 + sin(_t * 2.0) * 2.0
	var ac := WorldPalette.accent()
	draw_circle(Vector2.ZERO, r + 18, Color(ac, 0.05))
	draw_arc(Vector2.ZERO, r + 10, _t * 0.6, _t * 0.6 + PI * 1.4, 48, Color(ac, 0.5), 1.5)
	draw_arc(Vector2.ZERO, r, 0, TAU, 64, Color(ac, 0.9), 2.0)
	draw_circle(Vector2.ZERO, r * 0.42, WorldPalette.gold() if busy else Color(WorldPalette.gold(), 0.5))
	draw_string(font, Vector2(-80, r + 34), display_name, HORIZONTAL_ALIGNMENT_CENTER, 160, 15, ac)
	_draw_bubble(font, Vector2(0, -r + 10))


func _draw_bubble(font: Font, anchor: Vector2) -> void:
	if _bubble == "" or _t > _bubble_until:
		return
	var alpha := clampf((_bubble_until - _t) / 1.5, 0.0, 1.0)
	var width := 176.0
	var lines := _wrap(font, _bubble, width - 16, 11)
	var h := 10.0 + lines.size() * 14.0
	var top := anchor + Vector2(-width / 2.0, -48 - h)
	var tip := PackedVector2Array([anchor + Vector2(-6, -48), anchor + Vector2(6, -48), anchor + Vector2(0, -38)])
	if bubble_below:
		var y0 := (home - position).y + 66 + bubble_stagger
		top = Vector2(anchor.x - width / 2.0, y0)
		tip = PackedVector2Array([Vector2(anchor.x - 6, y0), Vector2(anchor.x + 6, y0), Vector2(anchor.x, y0 - 8)])
	_bubble_base = Rect2(top, Vector2(width, h))
	var box := Rect2(top + bubble_shift, Vector2(width, h))
	if bubble_shift.length() > 2.0:
		var edge := Vector2(clampf(tip[2].x, box.position.x + 8, box.end.x - 8), box.end.y if box.end.y < tip[2].y else box.position.y)
		draw_line(tip[2], edge, Color(WorldPalette.violet(), 0.6 * alpha), 1.0)
	var vi := WorldPalette.violet()
	var fill := WorldPalette.bubble_fill()
	draw_rect(box, Color(fill, fill.a * alpha))
	draw_rect(box, Color(vi, 0.8 * alpha), false, 1.0)
	draw_colored_polygon(tip, Color(vi, 0.8 * alpha))
	var top_drawn := box.position
	for i in lines.size():
		draw_string(font, top_drawn + Vector2(8, 16 + i * 14), lines[i], HORIZONTAL_ALIGNMENT_LEFT, width - 16, 11, Color(WorldPalette.text(), alpha))


func _draw_stamp(font: Font, anchor: Vector2) -> void:
	if _stamp == "" or _t > _stamp_until:
		return
	var k := clampf((_stamp_until - _t) / STAMP_SECONDS, 0.0, 1.0)
	var scale_ := 1.0 + (1.0 - k) * 0.15
	var pos := anchor + Vector2(26, -26)
	draw_set_transform(pos, -0.25, Vector2(scale_, scale_))
	var w := font.get_string_size(_stamp, HORIZONTAL_ALIGNMENT_LEFT, -1, 14).x + 12
	var sc := WorldPalette.ink(_stamp_color)
	draw_rect(Rect2(Vector2(-w / 2.0, -12), Vector2(w, 20)), Color(sc, 0.15 * k))
	draw_rect(Rect2(Vector2(-w / 2.0, -12), Vector2(w, 20)), Color(sc, k), false, 2.0)
	draw_string(font, Vector2(-w / 2.0, 3), _stamp, HORIZONTAL_ALIGNMENT_CENTER, w, 14, Color(sc, k))
	draw_set_transform(Vector2.ZERO, 0.0, Vector2.ONE)


static func _wrap(font: Font, text: String, width: float, size: int) -> PackedStringArray:
	var out := PackedStringArray()
	var line := ""
	for word in text.split(" ", false):
		var candidate := word if line == "" else line + " " + word
		if font.get_string_size(candidate, HORIZONTAL_ALIGNMENT_LEFT, -1, size).x > width and line != "":
			out.append(line)
			line = word
		else:
			line = candidate
		if out.size() >= 4:
			break
	if line != "" and out.size() < 5:
		out.append(line)
	return out
