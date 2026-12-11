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
	var body_col := color if busy else color.darkened(0.45)
	if agent_name == "albert":
		_draw_core(font, busy)
		return

	# The robot sits behind its desk: body first, then the desk over its lower half, then
	# the monitor beside it. The desk is drawn relative to home so it stays put when the
	# agent walks over to another desk.
	var at_desk := home - position
	var c := Vector2(0, -30 + bob)
	if _hover:
		draw_circle(c + Vector2(0, 10), 36, Color(color, 0.08))
	draw_rect(Rect2(c + Vector2(-13, 6), Vector2(26, 26)), body_col)
	draw_circle(c, 13, body_col)
	var eye := Color(0.01, 0.03, 0.05)
	var blink := 1.0 if fmod(_t, 4.3) > 0.12 else 0.2
	draw_rect(Rect2(c + Vector2(-7, -3), Vector2(4, 5 * blink)), eye)
	draw_rect(Rect2(c + Vector2(3, -3), Vector2(4, 5 * blink)), eye)
	draw_line(c + Vector2(0, -13), c + Vector2(0, -20), body_col, 2.0)
	draw_circle(c + Vector2(0, -21), 3, Color(1.0, 0.69, 0.0) if busy else body_col)
	var typing := busy and state != State.WALKING
	if typing:
		var hand := sin(_t * 18.0) * 3.0
		draw_line(c + Vector2(-13, 14), c + Vector2(-19, 28 + hand), body_col, 3.0)
		draw_line(c + Vector2(13, 14), c + Vector2(19, 28 - hand), body_col, 3.0)
		var a := _t * 4.0
		draw_arc(c, 19, a, a + 2.0, 16, Color(1.0, 0.69, 0.0, 0.9), 2.0)
	var desk := Rect2(at_desk + Vector2(-desk_size.x / 2.0, -2), desk_size)
	draw_rect(desk, Color(0.04, 0.08, 0.11))
	draw_rect(desk, Color(color, 0.35), false, 1.0)
	var mon := Rect2(at_desk + Vector2(24, -24), Vector2(30, 21))
	var glow := 0.2 + (0.5 + 0.2 * sin(_t * 9.0) if typing else 0.0)
	draw_rect(mon, Color(color, glow))
	draw_rect(mon, Color(color, 0.8), false, 1.0)
	draw_line(at_desk + Vector2(39, -3), at_desk + Vector2(39, -1), Color(color, 0.8), 2.0)

	# name and model
	draw_string(font, at_desk + Vector2(-60, 42), display_name, HORIZONTAL_ALIGNMENT_CENTER, 120, FONT_SIZE, Color(color, 0.95))
	if model != "":
		draw_string(font, at_desk + Vector2(-60, 55), model.to_upper(), HORIZONTAL_ALIGNMENT_CENTER, 120, 10, Color(0.36, 0.48, 0.54))

	_draw_bubble(font, c)
	_draw_stamp(font, c)


func _draw_core(font: Font, busy: bool) -> void:
	var r := 46.0 + sin(_t * 2.0) * 2.0
	draw_circle(Vector2.ZERO, r + 18, Color(0.13, 0.83, 0.93, 0.05))
	draw_arc(Vector2.ZERO, r + 10, _t * 0.6, _t * 0.6 + PI * 1.4, 48, Color(0.13, 0.83, 0.93, 0.5), 1.5)
	draw_arc(Vector2.ZERO, r, 0, TAU, 64, Color(0.13, 0.83, 0.93, 0.9), 2.0)
	draw_circle(Vector2.ZERO, r * 0.42, Color(1.0, 0.69, 0.0) if busy else Color(0.96, 0.7, 0.0, 0.5))
	draw_string(font, Vector2(-80, r + 34), display_name, HORIZONTAL_ALIGNMENT_CENTER, 160, 15, Color(0.13, 0.83, 0.93))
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
		draw_line(tip[2], edge, Color(0.69, 0.48, 1.0, 0.6 * alpha), 1.0)
	draw_rect(box, Color(0.04, 0.08, 0.11, 0.94 * alpha))
	draw_rect(box, Color(0.69, 0.48, 1.0, 0.8 * alpha), false, 1.0)
	draw_colored_polygon(tip, Color(0.69, 0.48, 1.0, 0.8 * alpha))
	var top_drawn := box.position
	for i in lines.size():
		draw_string(font, top_drawn + Vector2(8, 16 + i * 14), lines[i], HORIZONTAL_ALIGNMENT_LEFT, width - 16, 11, Color(0.81, 0.91, 0.95, alpha))


func _draw_stamp(font: Font, anchor: Vector2) -> void:
	if _stamp == "" or _t > _stamp_until:
		return
	var k := clampf((_stamp_until - _t) / STAMP_SECONDS, 0.0, 1.0)
	var scale_ := 1.0 + (1.0 - k) * 0.15
	var pos := anchor + Vector2(26, -26)
	draw_set_transform(pos, -0.25, Vector2(scale_, scale_))
	var w := font.get_string_size(_stamp, HORIZONTAL_ALIGNMENT_LEFT, -1, 14).x + 12
	draw_rect(Rect2(Vector2(-w / 2.0, -12), Vector2(w, 20)), Color(_stamp_color, 0.15 * k))
	draw_rect(Rect2(Vector2(-w / 2.0, -12), Vector2(w, 20)), Color(_stamp_color, k), false, 2.0)
	draw_string(font, Vector2(-w / 2.0, 3), _stamp, HORIZONTAL_ALIGNMENT_CENTER, w, 14, Color(_stamp_color, k))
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
