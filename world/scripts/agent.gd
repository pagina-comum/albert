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
var look_style: String = "soft"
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
var _soft: bool = true
## After a verdict the agent reacts for a moment: hops and sparkles on PASS, fumes on FAIL.
var _mood: String = ""
var _mood_until: float = 0.0
## Set by the world from the run: asleep while it waits out a usage limit, waiting (a question
## mark) while the run is paused for you. Agents with nothing to do also doze off by themselves.
var asleep: bool = false
var waiting: bool = false
var _idle_since: float = 0.0
const DOZE_SECONDS := 75.0
## Fixed mood for the moods showcase (--moods); empty means "follow the agent's state".
var pinned_mood: String = ""
## Open cards on this agent's plate (from the office feed); -1 when unknown. Shown as sticky
## notes on the desk; none left sends the agent to the lounge.
var todos: int = -1
## Overview copies of agents in a room's lounge corner have no desk.
var show_desk: bool = true
## What the agent does on a break: the kind of lounge spot it took (sofa, armchair, beanbag,
## coffee, books, foosball), or "" at the desk.
var activity: String = ""

# animation state
var _face: float = 1.0 # which way the agent looks: -1 left, 1 right
var _step: float = 0.0 # walk cycle phase
var _was_walking: bool = false
var _land_t: float = -10.0
var _last_mood: String = ""
var _pop_t: float = -10.0 # when the mood last changed: a little pop and an emote
var _idea_at: float = -10.0 # when idea() was last called
var _seed: float = 0.0 # per agent, so a team does not stretch or sip in unison
var _fx: Array = [] # particles in parent coordinates: {p, v, life, ttl, kind, col, spin}
const LIGHT_DIR := Vector2(-0.55, -0.75)


func setup(name_: String, class_: String, model_: String, color_: Color, home_: Vector2) -> void:
	agent_name = name_
	display_name = WorldBrand.acronym if name_ == "albert" else name_.trim_prefix("loop-")
	agent_class = class_
	model = model_
	color = color_
	class_color = color_
	home = home_
	position = home_
	_walk_target = home_
	_t = randf() * 10.0
	_idle_since = _t
	_seed = float(absi(hash(name_)) % 997) / 97.0
	if name_ == "albert":
		# the orchestrator is the queen of all the monsters, also when no console sends looks
		set_look({"body": "queen", "eyes": "big", "accessory": "none", "color": "violet", "style": "soft"})


func _process(delta: float) -> void:
	_t += delta
	var dest := _walk_target
	var walking := position.distance_to(dest) > 2.0
	if walking:
		state = State.WALKING
		if absf(dest.x - position.x) > 2.0:
			_face = signf(dest.x - position.x)
		var before := _step
		_step += delta * 13.0 * clampf(_walk_speed / WALK_SPEED, 0.6, 2.2)
		position = position.move_toward(dest, _walk_speed * delta)
		# a puff of dust each time a foot lands
		if int(before / PI) != int(_step / PI):
			_puff(Vector2(-_face * 9.0, 1.0), "dust", 1)
	else:
		position = dest
		state = State.WORKING if not open_spans.is_empty() else State.IDLE
		if _was_walking:
			_land_t = _t
			_puff(Vector2(-12, 1), "dust", 1)
			_puff(Vector2(12, 1), "dust", 1)
	_was_walking = walking
	var m := current_mood()
	if m != _last_mood:
		if _last_mood != "":
			_pop_t = _t
			if m == "angry":
				_puff(Vector2(0, -60), "smoke", 3)
		_last_mood = m
	_tick_fx(delta)
	if not open_spans.is_empty():
		_idle_since = _t
	var mouse := get_local_mouse_position()
	_hover = pinned_mood == "" and Rect2(Vector2(-45, -60), Vector2(90, 110)).has_point(mouse)
	queue_redraw()


# ---------------------------------------------------------------- events

## Long walks speed up so a critic always arrives within WALK_MAX_SECONDS: a review that ends
## while the reviewer is still crossing the room would stamp its verdict at the wrong desk.
func _walk_to(dest: Vector2) -> void:
	_walk_target = dest
	_walk_speed = maxf(WALK_SPEED, position.distance_to(dest) / WALK_MAX_SECONDS)


func begin_span(span_id: String, summary: String, target: String, walk_to: Variant = null) -> void:
	open_spans[span_id] = {"summary": summary, "target": target, "since": Time.get_unix_time_from_system()}
	# new work wakes the agent up and settles any earlier temper
	asleep = false
	waiting = false
	_idle_since = _t
	if _mood == "angry":
		_mood = ""
	if walk_to is Vector2:
		_walk_to(walk_to + Vector2(70, 10))
	elif position.distance_to(home) > 4.0:
		_walk_to(home) # called back from the lounge: hurry to the desk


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
	look_style = String(look.get("style", look_style))
	color = WorldPalette.look_color(look_color, class_color)


func look() -> Dictionary:
	return {"body": look_body, "eyes": look_eyes, "accessory": look_accessory, "color": look_color, "style": look_style}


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


## A light bulb over the head for a couple of seconds: the agent had an idea worth keeping
## (a proposal for the project memory).
func idea() -> void:
	_idea_at = _t


func stamp(text: String, col: Color) -> void:
	_stamp = text
	_stamp_color = col
	_stamp_until = _t + STAMP_SECONDS
	if text == "PASS":
		_puff(Vector2(0, -50), "confetti", 18)
	elif text not in ["ZZZ", "PLAN"]:
		_puff(Vector2(0, -50), "smoke", 5)
	if text == "PASS":
		_mood = "happy"
		_mood_until = _t + 3.2
	elif text == "ZZZ":
		asleep = true
	elif text != "PLAN":
		_mood = "angry"
		_mood_until = _t + 4.5
	_idle_since = _t


## What the agent acts out now: a fresh verdict first (happy, angry), then work, a run paused
## for you (waiting), a usage limit or a long quiet spell (sleeping), else idle.
func current_mood() -> String:
	if pinned_mood != "":
		return pinned_mood
	if _mood != "" and _t < _mood_until:
		return _mood
	if is_busy():
		return "working"
	if waiting:
		return "waiting"
	if asleep:
		return "sleeping"
	if not awake and _t - _idle_since > DOZE_SECONDS:
		return "sleeping"
	return "idle"


## A break in the lounge (a Vector2 spot) or back to the desk (null). Only while idle: work
## always wins, and the stroll there is slower than the dash back.
var rest_spot: Variant = null
func rest_at(spot: Variant, kind: String = "") -> void:
	rest_spot = spot
	activity = kind if spot is Vector2 else ""
	if is_busy():
		return
	var dest: Vector2 = spot if spot is Vector2 else home
	if _walk_target.distance_to(dest) > 1.0:
		_walk_target = dest
		_walk_speed = WALK_SPEED * 0.5


## A walk to a new spot at an easy pace (the office's lounge corner and back).
func stroll_to(dest: Vector2) -> void:
	_walk_target = dest
	_walk_speed = maxf(WALK_SPEED * 0.45, position.distance_to(dest) / 2.2)


func clear_spans() -> void:
	open_spans.clear()
	_walk_target = home


## Forget what this agent last said: a team opened fresh must not repeat another project's thought.
func hush() -> void:
	last_thought = ""
	_bubble = ""
	_bubble_until = 0.0


func is_busy() -> bool:
	return not open_spans.is_empty()


func current_summary() -> String:
	for k in open_spans:
		return String(open_spans[k]["summary"])
	return ""


# ---------------------------------------------------------------- particles

## Small effects that outlive a frame: dust under the feet, confetti after a PASS, smoke after
## a FAIL. Kept in the parent's coordinates so dust stays where the foot landed.
func _puff(at: Vector2, kind: String, n: int) -> void:
	if _fx.size() > 80:
		return
	var palette := [Color("#ffd54a"), Color("#ff6b8b"), Color("#5ad1ff"), Color("#7cf29a"), Color("#c69cff")]
	for i in n:
		var d := {"p": position + at * scale, "life": 0.0, "kind": kind, "spin": randf() * TAU}
		match kind:
			"confetti":
				d["v"] = Vector2(randf_range(-90, 90), randf_range(-170, -70))
				d["ttl"] = randf_range(1.1, 1.7)
				d["col"] = palette[i % palette.size()]
			"smoke":
				d["v"] = Vector2(randf_range(-18, 18), randf_range(-38, -20))
				d["ttl"] = randf_range(0.9, 1.4)
				d["col"] = Color(0.55, 0.57, 0.62)
			_:
				d["v"] = Vector2(randf_range(-14, 14), randf_range(-12, -4))
				d["ttl"] = 0.45
				d["col"] = Color(0.6, 0.55, 0.48) if WorldPalette.light else Color(0.55, 0.6, 0.66)
		_fx.append(d)


func _tick_fx(delta: float) -> void:
	var keep: Array = []
	for d in _fx:
		d["life"] = float(d["life"]) + delta
		if float(d["life"]) >= float(d["ttl"]):
			continue
		var v: Vector2 = d["v"]
		if String(d["kind"]) == "confetti":
			v.y += 260.0 * delta
			v.x *= 0.985
		d["v"] = v
		d["p"] = (d["p"] as Vector2) + v * delta
		d["spin"] = float(d["spin"]) + delta * 9.0
		keep.append(d)
	_fx = keep


func _draw_fx() -> void:
	var sc := scale.x if scale.x > 0.01 else 1.0
	for d in _fx:
		var k := float(d["life"]) / float(d["ttl"])
		var p := ((d["p"] as Vector2) - position) / sc
		var col: Color = d["col"]
		match String(d["kind"]):
			"confetti":
				var a := float(d["spin"])
				var dx := Vector2(cos(a), sin(a)) * 3.0
				var dy := Vector2(-sin(a), cos(a)) * 1.6 * absf(cos(a * 1.7))
				draw_colored_polygon(PackedVector2Array([p - dx - dy, p + dx - dy, p + dx + dy, p - dx + dy]), Color(col, 1.0 - k * k))
			"smoke":
				draw_circle(p, 4.0 + k * 9.0, Color(col, 0.55 * (1.0 - k)))
			_:
				draw_circle(p, 2.0 + k * 4.0, Color(col, 0.45 * (1.0 - k)))


# ---------------------------------------------------------------- drawing

func _draw() -> void:
	var font := ThemeDB.fallback_font
	var busy := is_busy()
	if agent_name == "albert":
		_draw_core(font, busy)
		return
	_soft = look_style != "flat"
	var mood := current_mood()
	if pinned_mood == "working":
		busy = true
	var happy := mood == "happy"
	var angry := mood == "angry"
	var sleeping := mood == "sleeping"
	var walking := state == State.WALKING
	# on a break: the spot it took decides what it does there
	var act := activity if (activity != "" and not walking and not busy) else ""
	var seated := act in ["sofa", "armchair", "beanbag"]
	var away := (home - position).length() > 40.0 or not show_desk
	var bob := sin(_t * (6.0 if busy else 1.6)) * (1.5 if busy else 2.5)
	var tilt := 0.0
	var shake := 0.0
	# idle at the desk with time on its hands: now and then a big stretch
	var stretch := 0.0
	if mood == "idle" and not walking and not away:
		var sc_ := fmod(_t + _seed * 3.0, 15.0)
		if sc_ > 13.6:
			stretch = sin((sc_ - 13.6) / 1.4 * PI)
	# foosball: a cheer every few seconds when a goal goes in
	var cheer := act == "foosball" and fmod(_t + _seed, 7.0) > 6.3
	if walking:
		bob = -absf(sin(_step)) * 4.5
		tilt = sin(_step) * 0.06
	elif cheer:
		bob = -absf(sin(_t * 12.0)) * 9.0
	elif happy:
		bob = -absf(sin(_t * 7.0)) * 10.0 # hops after a PASS
	elif angry:
		bob = 1.5
		# bursts of shaking with a breath in between, like stamping its feet
		if fmod(_t, 1.4) < 0.55:
			shake = sin(_t * 60.0) * 2.4
	elif sleeping:
		bob = 2.5 + sin(_t * 1.3) * 1.4 # slow deep breaths, a little sunk
		tilt = -0.08 + sin(_t * 1.3) * 0.02 # head lolls to one side
	elif mood == "waiting":
		tilt = sin(_t * 2.6) * 0.07 # sways from foot to foot
	var base := WorldPalette.ink(color)
	var lit := (busy or awake) and not sleeping
	var body_col := base if lit else (base.darkened(0.45) if not WorldPalette.light else base.lightened(0.25))
	if _soft and not lit:
		# shading needs some light to read, so soft idle agents dim less than flat ones
		body_col = base.darkened(0.22) if not WorldPalette.light else base.lightened(0.1)
	if angry:
		body_col = body_col.lerp(Color(1.0, 0.25, 0.2), 0.18 + 0.1 * sin(_t * 8.0))

	# The agent sits behind its desk: body first, then the desk over its lower half, then
	# the monitor beside it. The desk is drawn relative to home so it stays put when the
	# agent walks over to another desk.
	var at_desk := home - position
	if seated:
		bob += 9.0 # sunk into the seat
		if sleeping and act == "sofa":
			tilt = -0.55 + sin(_t * 1.3) * 0.02 # curled up on the cushions
	var c := Vector2(shake, -30 + bob)
	if _hover:
		draw_circle(c + Vector2(0, 10), 36, Color(base, 0.10))
	if _soft:
		# contact shadow: under the desk at home, on the floor while walking; it shrinks
		# while the agent is in the air
		var lift := clampf(-bob / 10.0, 0.0, 1.0) if happy else 0.0
		draw_colored_polygon(_ellipse(Vector2(0, 3), 22 - lift * 7.0, 5 - lift * 1.5, 20), Color(0, 0, 0, (0.22 if not WorldPalette.light else 0.12) * (1.0 - lift * 0.4)))
	# squash and stretch around the feet: typing bounces, idle breathes, walking leans, a
	# sleeper heaves, a happy hop squashes on landing
	var k := sin(_t * (12.0 if busy else 1.6)) * (0.035 if busy else 0.02)
	if sleeping:
		k = sin(_t * 1.3) * 0.04
	elif happy:
		k = 0.06 if bob > -1.5 else -0.03
	elif walking:
		k = 0.05 * cos(_step * 2.0) # stretch mid-stride, squash on each step
	k += stretch * 0.07
	var landed := _t - _land_t
	if landed < 0.32:
		k -= 0.13 * (1.0 - landed / 0.32) # a soft squash on arrival
	var lean := 0.0
	if walking:
		lean = clampf((_walk_target.x - position.x) / 300.0, -0.1, 0.1)
	# a mood change pops the whole agent, like a cartoon double take
	var popped := _t - _pop_t
	var pop := 1.0 + (0.17 * sin(popped / 0.38 * PI) * (1.0 - popped / 0.38) if popped < 0.38 else 0.0)
	if away and not seated:
		_draw_feet(Vector2(shake, 0), body_col, walking)
	if _soft or tilt != 0.0 or pop != 1.0:
		draw_set_transform(Vector2.ZERO, lean + tilt, (Vector2(1.0 - k * 0.6, 1.0 + k) if _soft else Vector2.ONE) * pop)
	var blink := 1.0 if fmod(_t, 4.3) > 0.12 else 0.2
	var f := _draw_body(c, body_col, busy)
	var h: Vector2 = f["head"]
	var r: float = f["r"]
	if not f.get("no_antenna", false):
		draw_line(h + Vector2(0, -r), h + Vector2(0, -r - 7), body_col, 2.0)
		_ball(h + Vector2(0, -r - 8), 3.2, WorldPalette.gold() if busy else (WorldPalette.red() if angry else body_col))
	if (sleeping or happy) and look_eyes != "visor":
		_draw_mood_eyes(h, r, mood)
	else:
		_draw_eyes(h, r, blink, body_col)
	if angry:
		_draw_brows(h, r)
	_draw_face(h, r, mood)
	_draw_accessory(h, r, float(f["neck"]), body_col)
	var typing := busy and state != State.WALKING
	if stretch > 0.0:
		var sh0 := Vector2(h.x, float(f["neck"]))
		var up := stretch * (r + 16.0)
		draw_line(sh0 + Vector2(-12, 0), sh0 + Vector2(-16 - stretch * 4.0, -up), body_col, 3.5)
		draw_line(sh0 + Vector2(12, 0), sh0 + Vector2(16 + stretch * 4.0, -up), body_col, 3.5)
	if act != "":
		_draw_activity(act, h, r, float(f["neck"]), body_col, mood, cheer)
	if typing:
		var hand := sin(_t * 18.0) * 3.0
		var sh := Vector2(h.x, float(f["neck"]))
		draw_line(sh + Vector2(-13, 2), sh + Vector2(-19, 16 + hand), body_col, 3.5 if _soft else 3.0)
		draw_line(sh + Vector2(13, 2), sh + Vector2(19, 16 - hand), body_col, 3.5 if _soft else 3.0)
		var a := _t * 4.0
		draw_arc(h, r + 6, a, a + 2.0, 16, Color(WorldPalette.gold(), 0.9), 2.0)
	draw_set_transform(Vector2.ZERO, 0.0, Vector2.ONE)
	_draw_mood_fx(font, mood, h, r, at_desk, typing)
	if popped < 1.6:
		_draw_emote(mood, h + Vector2(r * 0.9, -r - 20), popped)
	if typing and fmod(_t + _seed * 5.0, 11.0) > 9.9:
		_draw_idea(h + Vector2(-r * 0.2, -r - 22), fmod(_t + _seed * 5.0, 11.0) - 9.9)
	if _t - _idea_at < 4.0:
		# a real idea: the team proposed something for the project memory
		_draw_idea(h + Vector2(r * 0.4, -r - 26), minf(_t - _idea_at, 0.6 + 0.5 * absf(sin((_t - _idea_at) * 3.0))))
	_draw_fx()
	if not show_desk:
		draw_string(font, Vector2(-60, 18), display_name, HORIZONTAL_ALIGNMENT_CENTER, 120, 10, Color(base, 0.85))
		_draw_bubble(font, c)
		_draw_stamp(font, c)
		return
	var desk := Rect2(at_desk + Vector2(-desk_size.x / 2.0, -2), desk_size)
	if _soft:
		_box(desk, WorldPalette.desk_fill(), 5.0)
	else:
		draw_rect(desk, WorldPalette.desk_fill())
	draw_rect(desk, Color(base, 0.45 if WorldPalette.light else 0.35), false, 1.0)
	var mon := Rect2(at_desk + Vector2(24, -24), Vector2(30, 21))
	var glow := 0.2 + (0.5 + 0.2 * sin(_t * 9.0) if typing else 0.0)
	draw_rect(mon, Color(base, glow))
	draw_rect(mon, Color(base, 0.8), false, 1.0)
	if _soft and typing:
		# screen light spilling onto the agent's side
		draw_circle(at_desk + Vector2(30, -18), 18, Color(base, 0.08))
	draw_line(at_desk + Vector2(39, -3), at_desk + Vector2(39, -1), Color(base, 0.8), 2.0)
	if typing:
		# a keyboard whose keys light up under the fingers
		var kb := Rect2(at_desk + Vector2(-17, -7), Vector2(34, 5))
		draw_rect(kb, Color(base, 0.35))
		var key := int(_t * 16.0 + _seed * 7.0) % 6
		draw_rect(Rect2(kb.position + Vector2(2 + key * 5.2, 1), Vector2(4, 3)), Color(WorldPalette.gold(), 0.9))
	if todos > 0:
		_draw_sticky_notes(font, at_desk + Vector2(-desk_size.x / 2.0 + 6, -2))
	if rest_spot is Vector2 and at_desk.length() > 40.0:
		# on a break: a note on the screen, and the name goes with the agent
		var note := Rect2(mon.position + Vector2(4, 3), Vector2(22, 14))
		draw_rect(note, Color(1.0, 0.86, 0.35))
		draw_string(font, note.position + Vector2(0, 11), "BRB", HORIZONTAL_ALIGNMENT_CENTER, note.size.x, 8, Color(0.25, 0.2, 0.1))
		draw_string(font, Vector2(-60, 18), display_name, HORIZONTAL_ALIGNMENT_CENTER, 120, 10, Color(base, 0.85))

	# name and model
	draw_string(font, at_desk + Vector2(-60, 42), display_name, HORIZONTAL_ALIGNMENT_CENTER, 120, FONT_SIZE, Color(base, 0.95))
	if model != "":
		draw_string(font, at_desk + Vector2(-60, 55), model.to_upper(), HORIZONTAL_ALIGNMENT_CENTER, 120, 10, WorldPalette.dim())

	_draw_bubble(font, c)
	_draw_stamp(font, c)


# ---------------------------------------------------------------- acting it out

## Two little feet under the body when it is away from the desk: they take turns lifting
## while it walks and stand side by side when it stops.
func _draw_feet(c: Vector2, col: Color, walking: bool) -> void:
	var shoe := col.darkened(0.38)
	for i in 2:
		var side := -1.0 if i == 0 else 1.0
		var ph := _step + (0.0 if i == 0 else PI)
		var stride := sin(ph) * 5.0 * _face if walking else 0.0
		var lift := maxf(0.0, -cos(ph)) * 3.5 if walking else 0.0
		var p := c + Vector2(side * 7.0 + stride, -lift)
		draw_colored_polygon(_ellipse(p, 5.5, 3.0, 12), shoe)
		if _soft:
			draw_colored_polygon(_ellipse(p + Vector2(-1.2, -1.0), 2.4, 1.1, 8), Color(1, 1, 1, 0.18))


## What it does with its hands on a break, by the spot it took in the lounge.
func _draw_activity(act: String, h: Vector2, r: float, neck: float, col: Color, mood: String, cheer: bool) -> void:
	var sh := Vector2(h.x, neck)
	var arm := 3.5 if _soft else 3.0
	match act:
		"coffee":
			# holds a mug at its side and lifts it for a sip every few seconds
			var cyc := fmod(_t + _seed * 2.0, 6.0)
			var sip := clampf((cyc - 4.4) / 0.3, 0.0, 1.0) * clampf((5.6 - cyc) / 0.3, 0.0, 1.0)
			var mug := (sh + Vector2(r + 4.0, 12.0)).lerp(h + Vector2(r * 0.55, r * 0.55), sip)
			draw_line(sh + Vector2(10, 2), mug + Vector2(-2, 2), col, arm)
			_box(Rect2(mug + Vector2(-4, -5), Vector2(8, 9)), Color("#f4efe6"), 2.0)
			draw_rect(Rect2(mug + Vector2(-4, -5), Vector2(8, 2)), Color("#6b3f22"))
			draw_arc(mug + Vector2(5, -0.5), 2.6, -PI * 0.5, PI * 0.5, 8, Color("#f4efe6"), 1.4)
			for i in 2:
				var k := fmod(_t * 0.7 + float(i) * 0.5, 1.0)
				var p := mug + Vector2(sin(k * 6.0 + float(i)) * 2.5 - 1.0 + float(i) * 2.0, -7.0 - k * 12.0)
				draw_circle(p, 1.4 + k * 1.2, Color(1, 1, 1, 0.45 * (1.0 - k)))
		"books":
			# an open book held up to the face; a page turns now and then
			var b := h + Vector2(0, r * 0.95)
			draw_line(sh + Vector2(-10, 2), b + Vector2(-8, 3), col, arm)
			draw_line(sh + Vector2(10, 2), b + Vector2(8, 3), col, arm)
			var cover := Color("#3a6ea5") if agent_class != "critic" else Color("#a5523a")
			draw_colored_polygon(PackedVector2Array([b + Vector2(-13, -6), b + Vector2(0, -3), b + Vector2(13, -6), b + Vector2(13, 5), b + Vector2(0, 8), b + Vector2(-13, 5)]), cover)
			draw_colored_polygon(PackedVector2Array([b + Vector2(-11, -5), b + Vector2(0, -2), b + Vector2(0, 6), b + Vector2(-11, 3.5)]), Color("#fbf6ea"))
			draw_colored_polygon(PackedVector2Array([b + Vector2(11, -5), b + Vector2(0, -2), b + Vector2(0, 6), b + Vector2(11, 3.5)]), Color("#f2ecdd"))
			var turn := fmod(_t + _seed, 4.0)
			if turn > 3.4:
				var x := lerpf(10.0, -10.0, (turn - 3.4) / 0.6)
				draw_line(b + Vector2(0, -2), b + Vector2(x, -4.5), Color("#d8cfbb"), 1.4)
				draw_line(b + Vector2(0, 6), b + Vector2(x, 3.5), Color("#d8cfbb"), 1.0)
		"foosball":
			if cheer:
				draw_line(sh + Vector2(-11, 0), sh + Vector2(-17, -r - 12), col, arm)
				draw_line(sh + Vector2(11, 0), sh + Vector2(17, -r - 12), col, arm)
			else:
				# hands on the rods, spinning them
				var j := sin(_t * 15.0 + _seed) * 4.0
				draw_line(sh + Vector2(-11, 2), sh + Vector2(-18 + j, 17), col, arm)
				draw_line(sh + Vector2(11, 2), sh + Vector2(18 - j, 17), col, arm)
		_:
			if mood == "sleeping":
				# a blanket pulled up to the chin
				var bl := PackedVector2Array()
				for i in 13:
					var a := PI * float(i) / 12.0
					bl.append(h + Vector2(cos(a) * (r + 9.0), r * 0.75 + sin(a) * 16.0 - 2.0 + sin(float(i) * 1.7) * 1.2))
				draw_colored_polygon(bl, Color("#8fb3e8") if not WorldPalette.light else Color("#b9d0f2"))
				draw_line(h + Vector2(-r - 8, r * 0.75 - 1), h + Vector2(r + 8, r * 0.75 - 1), Color("#6f93c8"), 2.0)
			else:
				# scrolling a phone, its screen lighting the face
				var ph := h + Vector2(r * 0.15, r + 9.0)
				draw_line(sh + Vector2(10, 2), ph + Vector2(3, 3), col, arm)
				draw_line(sh + Vector2(-10, 2), ph + Vector2(-3, 4), col, arm)
				draw_rect(Rect2(ph + Vector2(-4, -6), Vector2(8, 12)), Color("#20242c"))
				draw_rect(Rect2(ph + Vector2(-3, -5), Vector2(6, 10)), Color(0.55, 0.85, 1.0, 0.85))
				var line := fmod(_t * 6.0, 10.0)
				draw_line(ph + Vector2(-2, -5 + line), ph + Vector2(2, -5 + line), Color(1, 1, 1, 0.7), 1.0)
				draw_circle(h + Vector2(0, r * 0.4), r * 0.9, Color(0.55, 0.85, 1.0, 0.06))


## A thought balloon that pops up for a moment when the mood changes.
func _draw_emote(mood: String, at: Vector2, since: float) -> void:
	var grow := clampf(since / 0.18, 0.0, 1.0)
	var fade := clampf((1.6 - since) / 0.4, 0.0, 1.0)
	var s := grow * (1.0 + 0.2 * sin(clampf(since / 0.35, 0.0, 1.0) * PI))
	if s <= 0.01:
		return
	var col := Color.WHITE
	var fill := WorldPalette.bubble_fill()
	draw_circle(at, 11.0 * s, Color(fill, 0.95 * fade))
	draw_arc(at, 11.0 * s, 0, TAU, 20, Color(WorldPalette.violet(), 0.7 * fade), 1.2)
	draw_circle(at + Vector2(-8, 10) * s, 2.4 * s, Color(fill, 0.95 * fade))
	match mood:
		"happy":
			col = Color("#ff5a7a")
			var hc := at + Vector2(0, 1) * s
			draw_circle(hc + Vector2(-2.8, -2.0) * s, 3.4 * s, Color(col, fade))
			draw_circle(hc + Vector2(2.8, -2.0) * s, 3.4 * s, Color(col, fade))
			draw_colored_polygon(PackedVector2Array([hc + Vector2(-6.0, -1.0) * s, hc + Vector2(6.0, -1.0) * s, hc + Vector2(0, 6.0) * s]), Color(col, fade))
		"angry":
			col = Color("#ff2d2d")
			for q in [Vector2(-1, -1), Vector2(1, -1), Vector2(1, 1), Vector2(-1, 1)]:
				var ang := atan2(-q.y, -q.x)
				draw_arc(at + q * 2.6 * s, 2.5 * s, ang - 0.9, ang + 0.9, 8, Color(col, fade), 1.8)
		"sleeping":
			draw_string(ThemeDB.fallback_font, at + Vector2(-4, 5) * s, "z", HORIZONTAL_ALIGNMENT_LEFT, -1, int(14 * s), Color(WorldPalette.violet(), fade))
		"waiting":
			draw_string(ThemeDB.fallback_font, at + Vector2(-4, 6) * s, "?", HORIZONTAL_ALIGNMENT_LEFT, -1, int(16 * s), Color(WorldPalette.gold(), fade))
		"working":
			draw_string(ThemeDB.fallback_font, at + Vector2(-2.5, 6) * s, "!", HORIZONTAL_ALIGNMENT_LEFT, -1, int(16 * s), Color(WorldPalette.gold(), fade))
		_:
			for i in 3:
				draw_circle(at + Vector2(-5 + i * 5, 0) * s, 1.5 * s, Color(WorldPalette.dim(), fade))


## A light bulb over the head now and then while it works: it just had an idea.
func _draw_idea(at: Vector2, since: float) -> void:
	var k := clampf(since / 0.2, 0.0, 1.0) * clampf((1.1 - since) / 0.3, 0.0, 1.0)
	if k <= 0.0:
		return
	var glow := Color(1.0, 0.86, 0.3)
	for i in 8:
		var a := TAU * float(i) / 8.0 + _t
		draw_line(at + Vector2(cos(a), sin(a)) * 10.0, at + Vector2(cos(a), sin(a)) * (13.0 + 2.0 * sin(_t * 9.0)), Color(glow, 0.8 * k), 1.5)
	draw_circle(at, 7.0 * k, Color(glow, k))
	draw_circle(at + Vector2(-2, -2), 2.2 * k, Color(1, 1, 1, 0.8 * k))
	draw_rect(Rect2(at + Vector2(-3, 6) * k, Vector2(6, 4) * k), Color(0.55, 0.58, 0.62, k))


## Open cards on the agent's plate as sticky notes on the desk, with a count past three.
func _draw_sticky_notes(font: Font, at: Vector2) -> void:
	var cols := [Color("#ffe27a"), Color("#ffb3c7"), Color("#a8e6ff")]
	var n := mini(todos, 3)
	for i in n:
		var p := at + Vector2(float(i) * 7.0, -8.0 - float(i) * 1.5)
		var wob := sin(_t * 2.0 + float(i)) * 0.05
		draw_set_transform(p, -0.12 + float(i) * 0.1 + wob, Vector2.ONE)
		draw_rect(Rect2(Vector2(-5, -5), Vector2(10, 10)), cols[i % 3])
		draw_line(Vector2(-3, -1), Vector2(3, -1), Color(0, 0, 0, 0.3), 1.0)
		draw_line(Vector2(-3, 2), Vector2(2, 2), Color(0, 0, 0, 0.3), 1.0)
		draw_set_transform(Vector2.ZERO, 0.0, Vector2.ONE)
	if todos > 3:
		draw_string(font, at + Vector2(22, -5), "+%d" % (todos - 3), HORIZONTAL_ALIGNMENT_LEFT, -1, 9, WorldPalette.dim())


# ---------------------------------------------------------------- soft shading

## A shaded sphere: a dark rim, layers that brighten toward the light, a specular glint and a
## little bounce light from below. Flat style draws a plain disc.
func _ball(c: Vector2, r: float, col: Color, alpha: float = 1.0) -> void:
	if not _soft:
		draw_circle(c, r, Color(col, alpha))
		return
	draw_circle(c, r, Color(col.darkened(0.3), alpha))
	var light := LIGHT_DIR.normalized()
	for i in 6:
		var t := float(i) / 5.0
		var rr := r * (0.97 - 0.12 * float(i))
		var cc := col.darkened(0.1).lerp(col.lightened(0.32), t)
		draw_circle(c + light * (r - rr) * 0.75, rr, Color(cc, alpha))
	if r > 6.0:
		draw_arc(c, r * 0.86, PI * 0.25, PI * 0.75, 12, Color(col.lightened(0.45), 0.22 * alpha), maxf(r * 0.08, 1.0))
	draw_circle(c + light * r * 0.52, maxf(r * 0.13, 1.0), Color(1, 1, 1, 0.5 * alpha))


## Any outline, shaded by per-vertex color: lit toward the top left, shadowed bottom right.
func _shape(pts: PackedVector2Array, col: Color, alpha: float = 1.0) -> void:
	if not _soft:
		draw_colored_polygon(pts, Color(col, alpha))
		return
	var bb := Rect2(pts[0], Vector2.ZERO)
	for p in pts:
		bb = bb.expand(p)
	var cen := bb.get_center()
	var ext := maxf(bb.size.x, bb.size.y) * 0.5 + 0.001
	var light := LIGHT_DIR.normalized()
	var cols := PackedColorArray()
	for p in pts:
		var k := clampf(((p - cen) / ext).dot(light), -1.0, 1.0)
		var cc := col.lightened(0.3 * k) if k > 0.0 else col.darkened(-0.32 * k)
		cols.append(Color(cc, alpha))
	draw_polygon(pts, cols)


## A rounded box, shaded like _shape, with a soft highlight along its top edge.
func _box(rc: Rect2, col: Color, radius: float = 6.0, alpha: float = 1.0) -> void:
	if not _soft:
		draw_rect(rc, Color(col, alpha))
		return
	_shape(_rounded(rc, radius), col, alpha)
	draw_line(rc.position + Vector2(radius, 2.5), Vector2(rc.end.x - radius, rc.position.y + 2.5), Color(1, 1, 1, 0.22 * alpha), 2.0)


func _rounded(rc: Rect2, radius: float) -> PackedVector2Array:
	var rr := minf(radius, minf(rc.size.x, rc.size.y) * 0.5)
	var pts := PackedVector2Array()
	var corners := [
		[Vector2(rc.end.x - rr, rc.position.y + rr), -PI * 0.5],
		[Vector2(rc.end.x - rr, rc.end.y - rr), 0.0],
		[Vector2(rc.position.x + rr, rc.end.y - rr), PI * 0.5],
		[Vector2(rc.position.x + rr, rc.position.y + rr), PI],
	]
	for cn in corners:
		for i in 5:
			var a: float = float(cn[1]) + PI * 0.5 * float(i) / 4.0
			pts.append((cn[0] as Vector2) + Vector2(cos(a), sin(a)) * rr)
	return pts


func _ellipse(c: Vector2, rx: float, ry: float, n: int = 24) -> PackedVector2Array:
	var pts := PackedVector2Array()
	for i in n:
		var a := TAU * float(i) / float(n)
		pts.append(c + Vector2(cos(a) * rx, sin(a) * ry))
	return pts


func _iris(col: Color) -> Color:
	return Color.from_hsv(fmod(col.h + 0.45, 1.0), 0.55, 0.72)


# ---------------------------------------------------------------- looks

## Draws the silhouette and returns where the face goes: head center, head radius, neck y,
## and whether the body brings its own topper instead of the antenna.
func _draw_body(c: Vector2, col: Color, busy: bool) -> Dictionary:
	var shade := col.darkened(0.3)
	var horn := Color("#f2e6c9")
	match look_body:
		"round":
			_ball(c + Vector2(0, 10), 19, col)
			_ball(c + Vector2(-8, 28), 4, shade)
			_ball(c + Vector2(8, 28), 4, shade)
			return {"head": c + Vector2(0, 4), "r": 16.0, "neck": c.y + 20}
		"boxy":
			_box(Rect2(c + Vector2(-17, 9), Vector2(34, 25)), col, 5)
			_box(Rect2(c + Vector2(-15, -14), Vector2(30, 24)), col, 6)
			_box(Rect2(c + Vector2(-19, -7), Vector2(4, 9)), shade, 2)
			_box(Rect2(c + Vector2(15, -7), Vector2(4, 9)), shade, 2)
			_box(Rect2(c + Vector2(-6, 15), Vector2(12, 8)), shade, 2)
			return {"head": c + Vector2(0, -2), "r": 14.0, "neck": c.y + 10}
		"slim":
			_box(Rect2(c + Vector2(-10, -6), Vector2(20, 40)), col, 9)
			_ball(c + Vector2(0, -6), 10, col)
			draw_line(c + Vector2(-10, 12), c + Vector2(10, 12), shade, 2.0)
			return {"head": c + Vector2(0, -4), "r": 10.0, "neck": c.y + 8}
		"drone":
			var hv := c + Vector2(0, sin(_t * 3.0) * 3.0 - 4)
			_box(Rect2(hv + Vector2(-20, -1), Vector2(40, 4)), shade, 2)
			_ball(hv, 15, col)
			draw_line(hv + Vector2(0, -15), hv + Vector2(0, -21), shade, 2.0)
			var px := cos(_t * (24.0 if busy else 9.0)) * 15.0
			draw_line(hv + Vector2(-px, -22), hv + Vector2(px, -22), col.lightened(0.25), 2.5)
			draw_circle(hv + Vector2(0, 19), 3.5 + sin(_t * 12.0), Color(WorldPalette.gold(), 0.55 if busy else 0.2))
			return {"head": hv, "r": 15.0, "neck": hv.y + 15, "no_antenna": true}
		"cat":
			_box(Rect2(c + Vector2(-12, 8), Vector2(24, 24)), col, 9)
			var sway := sin(_t * 2.5) * 0.4
			draw_arc(c + Vector2(20, 20), 9, PI * 0.5 + sway, PI * 1.7 + sway, 12, col, 3.5)
			_shape(PackedVector2Array([c + Vector2(-13, -3), c + Vector2(-11, -21), c + Vector2(-2, -11)]), col)
			_shape(PackedVector2Array([c + Vector2(13, -3), c + Vector2(11, -21), c + Vector2(2, -11)]), col)
			_ball(c, 13, col)
			draw_colored_polygon(PackedVector2Array([c + Vector2(-10, -8), c + Vector2(-10, -17), c + Vector2(-5, -11)]), Color("#f4a3b5") if _soft else col.lightened(0.3))
			draw_colored_polygon(PackedVector2Array([c + Vector2(10, -8), c + Vector2(10, -17), c + Vector2(5, -11)]), Color("#f4a3b5") if _soft else col.lightened(0.3))
			draw_line(c + Vector2(-4, 5), c + Vector2(-14, 4), shade, 1.0)
			draw_line(c + Vector2(4, 5), c + Vector2(14, 4), shade, 1.0)
			return {"head": c, "r": 13.0, "neck": c.y + 12, "no_antenna": true}
		"owl":
			_shape(PackedVector2Array([c + Vector2(-15, -4), c + Vector2(-13, -16), c + Vector2(-6, -9)]), col)
			_shape(PackedVector2Array([c + Vector2(15, -4), c + Vector2(13, -16), c + Vector2(6, -9)]), col)
			_ball(c + Vector2(0, 8), 18, col)
			_ball(c + Vector2(0, 15), 11, col.lightened(0.28))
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
			_shape(pts, col, 0.92)
			return {"head": g + Vector2(0, 2), "r": 14.0, "neck": g.y + 14, "no_antenna": true}
		"blob":
			# a wide, wobbly jelly with two nub horns
			var b := c + Vector2(0, 6)
			_shape(PackedVector2Array([b + Vector2(-13, -15), b + Vector2(-9, -26), b + Vector2(-4, -18)]), col.lightened(0.15))
			_shape(PackedVector2Array([b + Vector2(13, -15), b + Vector2(9, -26), b + Vector2(4, -18)]), col.lightened(0.15))
			_shape(_ellipse(b, 23.0 + sin(_t * 2.2) * 0.8, 21.0 - sin(_t * 2.2) * 0.8, 28), col)
			return {"head": b + Vector2(0, -3), "r": 17.0, "neck": b.y + 14, "no_antenna": true}
		"furball":
			# a round fluff with a ragged outline that ripples, and two little horns
			var fb := c + Vector2(0, 6)
			_shape(PackedVector2Array([fb + Vector2(-9, -18), fb + Vector2(-14, -31), fb + Vector2(-3, -20)]), horn)
			_shape(PackedVector2Array([fb + Vector2(9, -18), fb + Vector2(14, -31), fb + Vector2(3, -20)]), horn)
			var fur := PackedVector2Array()
			for i in 40:
				var a := TAU * float(i) / 40.0
				var rad := 21.0 + (3.5 if i % 2 == 0 else 0.0) + sin(_t * 3.0 + float(i)) * 0.6
				fur.append(fb + Vector2(cos(a), sin(a)) * rad)
			_shape(fur, col)
			return {"head": fb + Vector2(0, -3), "r": 17.0, "neck": fb.y + 14, "no_antenna": true}
		"horned":
			# a big friendly beast: broad shoulders, a pale belly, curled horns
			_box(Rect2(c + Vector2(-22, -2), Vector2(44, 36)), col, 15)
			_shape(_ellipse(c + Vector2(0, 19), 12, 10, 20), col.lightened(0.3))
			for s in [-1.0, 1.0]:
				_shape(PackedVector2Array([c + Vector2(s * 10, -15), c + Vector2(s * 21, -22), c + Vector2(s * 25, -34), c + Vector2(s * 18, -27), c + Vector2(s * 6, -19)]), horn)
				_shape(PackedVector2Array([c + Vector2(s * 14, -5), c + Vector2(s * 23, -11), c + Vector2(s * 15, -1)]), col.darkened(0.1))
			_ball(c + Vector2(0, -4), 16, col)
			return {"head": c + Vector2(0, -4), "r": 16.0, "neck": c.y + 12, "no_antenna": true}
		"slime":
			# a translucent dome that drips, with bubbles drifting inside
			var sb := c + Vector2(0, 8)
			var pts2 := PackedVector2Array()
			for i in 17:
				var a := PI + PI * float(i) / 16.0
				pts2.append(sb + Vector2(cos(a) * 21.0, sin(a) * 22.0))
			for i in 9:
				var x := 21.0 - float(i) * 42.0 / 8.0
				var drip := (5.0 + sin(_t * 1.7 + float(i) * 1.3) * 3.0) if i % 3 == 1 else 0.0
				pts2.append(sb + Vector2(x, 20.0 + drip))
			_shape(pts2, col, 0.88)
			for i in 3:
				var y := fmod(_t * 6.0 + float(i) * 9.0, 26.0)
				draw_circle(sb + Vector2(-9.0 + float(i) * 9.0, 16.0 - y), 1.6 + float(i) * 0.4, Color(1, 1, 1, 0.3))
			return {"head": sb + Vector2(0, -6), "r": 17.0, "neck": sb.y + 10, "no_antenna": true}
		"octo":
			# a domed head over six waving tentacles
			for i in 6:
				var x0 := -15.0 + float(i) * 6.0
				var tent := PackedVector2Array()
				for j in 7:
					var y := float(j) * 4.5
					tent.append(c + Vector2(x0 + sin(_t * 2.6 + float(i) + float(j) * 0.7) * 2.5 * float(j) / 6.0 + (x0 * 0.04 * float(j)), 8.0 + y))
				draw_polyline(tent, col.darkened(0.12), 5.0, true)
				if _soft:
					draw_circle(tent[3], 1.2, Color(1, 1, 1, 0.35))
			_ball(c + Vector2(0, -2), 18, col)
			return {"head": c + Vector2(0, 0), "r": 16.0, "neck": c.y + 14, "no_antenna": true}
		"yeti":
			# tall and shaggy, with a pale face patch
			var fur2 := PackedVector2Array()
			var top := c + Vector2(0, -6)
			for i in 13:
				var a := PI + PI * float(i) / 12.0
				var rr := 17.0 + (2.5 if i % 2 == 0 else 0.0)
				fur2.append(top + Vector2(cos(a), sin(a)) * rr)
			for i in 11:
				var y := float(i) * 4.0
				fur2.append(top + Vector2(19.0 + (2.5 if i % 2 == 0 else 0.0), y))
			for i in 11:
				var y2 := 40.0 - float(i) * 4.0
				fur2.append(top + Vector2(-19.0 - (2.5 if i % 2 == 0 else 0.0), y2))
			_shape(fur2, col)
			_shape(_ellipse(c + Vector2(0, -4), 12.5, 11.5, 22), col.lightened(0.45))
			return {"head": c + Vector2(0, -5), "r": 12.0, "neck": c.y + 10, "no_antenna": true}
		"dino":
			# a chubby little dinosaur: tail, belly, spikes down its back
			_shape(PackedVector2Array([c + Vector2(12, 18), c + Vector2(31, 13), c + Vector2(15, 28)]), col)
			var spike := Color.from_hsv(fmod(col.h + 0.08, 1.0), clampf(col.s + 0.1, 0.0, 1.0), clampf(col.v * 0.85, 0.0, 1.0))
			for sp in [[Vector2(4, -17), -1.3], [Vector2(11, -12), -0.8], [Vector2(15, -3), -0.3], [Vector2(18, 7), 0.1]]:
				var p0: Vector2 = c + (sp[0] as Vector2)
				var dir := Vector2(cos(float(sp[1])), sin(float(sp[1])))
				_shape(PackedVector2Array([p0 - dir.orthogonal() * 4.0, p0 + dir * 8.0, p0 + dir.orthogonal() * 4.0]), spike)
			_ball(c + Vector2(2, 14), 16, col)
			_shape(_ellipse(c + Vector2(0, 19), 8, 9, 18), col.lightened(0.3))
			_ball(c + Vector2(-2, -4), 14, col)
			return {"head": c + Vector2(-2, -4), "r": 14.0, "neck": c.y + 10, "no_antenna": true}
		"mushroom":
			# a cream stem with a face, under a spotted cap
			_box(Rect2(c + Vector2(-12, 0), Vector2(24, 34)), Color("#f3e9d6") if not WorldPalette.light else Color("#efe2c8"), 10)
			var cap := PackedVector2Array()
			for i in 17:
				var a := PI + PI * float(i) / 16.0
				cap.append(c + Vector2(cos(a) * 25.0, 2.0 + sin(a) * 19.0))
			for i in 5:
				cap.append(c + Vector2(25.0 - float(i + 1) * 50.0 / 6.0, 2.0 + 3.0 * sin(PI * float(i + 1) / 6.0)))
			_shape(cap, col)
			for sp2 in [Vector2(-12, -6), Vector2(3, -12), Vector2(14, -3), Vector2(-3, -1)]:
				draw_circle(c + sp2, 3.2 if sp2.y < -5 else 2.4, Color(1, 1, 1, 0.85))
			return {"head": c + Vector2(0, 13), "r": 11.0, "neck": c.y + 24, "no_antenna": true}
		"queen":
			# The queen of all the monsters: a crimson cape with an ermine hem behind a plump
			# body, an ermine collar, curled horns under a jewelled crown, a scepter at her side.
			# Same drawing as the console's (looks.js), with o as the ground under her.
			var o := c + Vector2(0, 30)
			var ermine := Color("#fbf7ee")
			var spot := Color("#1b1b22")
			var cp := PackedVector2Array([o + Vector2(-13, -32)])
			for i in 9:
				cp.append(o + Vector2(-27.0 + 54.0 * float(i) / 8.0, -3.0 + sin(PI * float(i) / 8.0) * 2.5 + sin(_t * 2.0 + float(i)) * 0.6))
			cp.append(o + Vector2(13, -32))
			_shape(cp, Color("#b3123f"))
			_box(Rect2(o + Vector2(-27, -6), Vector2(54, 6)), ermine, 3)
			for x in [-20.0, -9.0, 2.0, 13.0, 22.0]:
				draw_colored_polygon(_ellipse(o + Vector2(x, -3), 1.0, 1.8, 8), spot)
			_shape(_ellipse(o + Vector2(0, -16), 17, 16, 28), col)
			_shape(_ellipse(o + Vector2(0, -12), 9, 8, 20), col.lightened(0.3))
			_shape(_ellipse(o + Vector2(0, -26), 15, 5, 24), ermine)
			for x in [-8.0, 0.0, 8.0]:
				draw_colored_polygon(_ellipse(o + Vector2(x, -26), 0.9, 1.6, 8), spot)
			for sx in [-1.0, 1.0]:
				_shape(PackedVector2Array([o + Vector2(sx * 10, -45), o + Vector2(sx * 19, -53), o + Vector2(sx * 18, -46), o + Vector2(sx * 13, -42)]), horn)
			_ball(o + Vector2(0, -36), 15, col)
			# the scepter's orb glows while she hands out work
			draw_line(o + Vector2(21, -5), o + Vector2(24, -38), Color("#c99a1c"), 2.6)
			if busy:
				draw_circle(o + Vector2(24.3, -41), 7.0 + sin(_t * 6.0) * 1.5, Color(WorldPalette.gold(), 0.3))
			_ball(o + Vector2(24.3, -41), 3.6, Color("#f2c230"))
			draw_circle(o + Vector2(24.3, -41), 1.3, Color("#e5484d"))
			_ball(o + Vector2(21, -17), 3.4, col)
			var cy := -48.0
			_shape(PackedVector2Array([o + Vector2(-11, cy + 2), o + Vector2(-12.5, cy - 10), o + Vector2(-6.5, cy - 4), o + Vector2(0, cy - 14),
				o + Vector2(6.5, cy - 4), o + Vector2(12.5, cy - 10), o + Vector2(11, cy + 2)]), Color("#f2c230"))
			_box(Rect2(o + Vector2(-11.5, cy - 1), Vector2(23, 4)), Color("#d9a514"), 1.5)
			for pp in [Vector2(-12.5, cy - 10), Vector2(0, cy - 14), Vector2(12.5, cy - 10)]:
				draw_circle(o + pp, 1.7, Color("#fff8e7"))
			draw_circle(o + Vector2(0, cy + 1), 1.7, Color("#e5484d"))
			draw_circle(o + Vector2(-6, cy + 1), 1.2, Color("#3b82f6"))
			draw_circle(o + Vector2(6, cy + 1), 1.2, Color("#22c55e"))
			# now and then a glint runs across the crown
			var gl := fmod(_t * 0.5 + _seed, 4.0)
			if gl < 1.0:
				_star(o + Vector2(-12.0 + gl * 24.0, cy - 6), 2.5 + sin(gl * PI) * 2.5, Color(1, 1, 1, sin(gl * PI) * 0.9))
			return {"head": o + Vector2(0, -36), "r": 15.0, "neck": o.y - 22, "no_antenna": true}
		_:
			_box(Rect2(c + Vector2(-13, 6), Vector2(26, 26)), col, 7)
			_ball(c, 13, col)
			return {"head": c, "r": 13.0, "neck": c.y + 12}


func _glossy_eye(p: Vector2, er: float, blink: float, col: Color) -> void:
	var e := WorldPalette.eye()
	if blink < 1.0:
		# closed: a lid in the body's color with a lash line
		draw_circle(p, er + 0.5, col)
		draw_arc(p, er * 0.75, PI * 0.15, PI * 0.85, 8, e, 1.6)
		return
	draw_circle(p + Vector2(0, 0.8), er + 0.9, Color(0, 0, 0, 0.18))
	draw_circle(p, er, Color(1, 1, 1, 0.97))
	var gaze := Vector2(sin(_t * 0.6) * er * 0.22, cos(_t * 0.45) * er * 0.1)
	if is_busy():
		gaze = Vector2(er * 0.18, er * 0.22) # eyes on the monitor
	draw_circle(p + gaze, er * 0.62, _iris(col))
	draw_circle(p + gaze, er * 0.34, e)
	draw_circle(p + gaze + Vector2(er * 0.22, -er * 0.28), maxf(er * 0.2, 1.0), Color(1, 1, 1, 0.95))
	draw_circle(p + gaze + Vector2(-er * 0.25, er * 0.22), maxf(er * 0.09, 0.6), Color(1, 1, 1, 0.8))


func _draw_eyes(h: Vector2, r: float, blink: float, col: Color) -> void:
	var e := WorldPalette.eye()
	var d := r * 0.42
	var white := Color(1, 1, 1, 0.95)
	match look_eyes:
		"visor":
			draw_rect(Rect2(h + Vector2(-r * 0.72, -4), Vector2(r * 1.44, 7)), e)
			var x := sin(_t * 3.0) * r * 0.5
			draw_circle(h + Vector2(x, -0.5), 2.2, Color(1.0, 0.36, 0.36) if is_busy() else col.lightened(0.5))
			if _soft:
				draw_line(h + Vector2(-r * 0.6, -3), h + Vector2(-r * 0.1, -3), Color(1, 1, 1, 0.25), 1.0)
		"wide":
			for s in [-1.0, 1.0]:
				draw_circle(h + Vector2(s * d, -1), 4.6, white)
				draw_circle(h + Vector2(s * d + sin(_t * 0.7) * 1.2, -1), 2.3 * maxf(blink, 0.4), e)
				if _soft:
					draw_circle(h + Vector2(s * d + 1.2, -2.4), 0.9, white)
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
			if _soft:
				draw_circle(h + Vector2(1.8, -3), 1.2, white)
		"big":
			var er := maxf(r * 0.31, 4.0)
			for s in [-1.0, 1.0]:
				_glossy_eye(h + Vector2(s * r * 0.41, -1), er, blink, col)
		"cyclops":
			_glossy_eye(h + Vector2(0, -2), maxf(r * 0.5, 6.0), blink, col)
		"googly":
			var gr := maxf(r * 0.3, 4.0)
			for s in [-1.0, 1.0]:
				var p := h + Vector2(s * r * 0.42, -2)
				draw_circle(p, gr, white)
				draw_arc(p, gr, 0, TAU, 16, Color(e, 0.6), 1.0)
				# loose pupils that roll and settle with gravity
				var wob := Vector2(sin(_t * 2.3 + s) * gr * 0.35, gr * 0.38 - absf(sin(_t * 3.1)) * gr * 0.3)
				draw_circle(p + wob, gr * 0.46, e)
		_:
			draw_rect(Rect2(h + Vector2(-d - 2, -3), Vector2(4, 5 * blink)), e)
			draw_rect(Rect2(h + Vector2(d - 2, -3), Vector2(4, 5 * blink)), e)
			if _soft and blink >= 1.0:
				draw_rect(Rect2(h + Vector2(-d - 1, -2.5), Vector2(1.2, 1.2)), white)
				draw_rect(Rect2(h + Vector2(d - 1, -2.5), Vector2(1.2, 1.2)), white)


## Soft style gives faces a mouth that reacts, and blushing cheeks.
func _draw_face(h: Vector2, r: float, mood: String) -> void:
	if look_eyes == "visor" or look_body in ["drone", "owl", "boxy"]:
		return
	var e := WorldPalette.eye()
	var m := h + Vector2(0, r * (0.74 if look_eyes == "cyclops" else 0.52))
	if _soft and look_body != "mushroom":
		var blush := Color(1.0, 0.25, 0.25, 0.45) if mood == "angry" else Color(1.0, 0.42, 0.5, 0.42 if mood == "happy" else 0.28)
		for s in [-1.0, 1.0]:
			draw_circle(h + Vector2(s * r * 0.66, r * 0.3), r * 0.15, blush)
	match mood:
		"happy":
			var pts := PackedVector2Array()
			for i in 9:
				var a := PI * float(i) / 8.0
				pts.append(m + Vector2(cos(a) * r * 0.3, sin(a) * r * 0.26 - 0.5))
			draw_colored_polygon(pts, Color("#5a1a24"))
			draw_circle(m + Vector2(0, r * 0.14), r * 0.1, Color("#f27a8c"))
		"angry":
			draw_arc(m + Vector2(0, r * 0.26), r * 0.22, PI * 1.15, PI * 1.85, 8, e, 1.9)
		"working":
			draw_circle(m, r * 0.08 + 0.7, Color("#5a1a24")) # an "o" of concentration
		"sleeping":
			# a little "o" that grows and shrinks with each snore
			var sn := 0.75 + 0.5 * (0.5 + 0.5 * sin(_t * 1.3))
			draw_colored_polygon(_ellipse(m, (r * 0.07 + 0.6) * sn, (r * 0.1 + 0.8) * sn, 12), Color("#5a1a24"))
		"waiting":
			draw_line(m + Vector2(-r * 0.14, 0), m + Vector2(r * 0.14, 0), e, 1.6)
		_:
			if _soft:
				draw_arc(m + Vector2(0, -r * 0.1), r * 0.2, PI * 0.15, PI * 0.85, 8, e, 1.6)


## Shut eyes asleep, "^ ^" when happy: the same for every eye style, so the mood reads at a glance.
func _draw_mood_eyes(h: Vector2, r: float, mood: String) -> void:
	var e := WorldPalette.eye()
	var one := look_eyes in ["mono", "cyclops"]
	var d := 0.0 if one else r * 0.42
	var w := 5.0 if one else 3.8
	var xs := [0.0] if one else [-1.0, 1.0]
	for sx in xs:
		var p := h + Vector2(float(sx) * d, 0)
		if mood == "sleeping":
			draw_arc(p + Vector2(0, -2.5), w, PI * 0.15, PI * 0.85, 10, e, 2.0)
		else:
			draw_arc(p + Vector2(0, 1.5), w, PI * 1.15, PI * 1.85, 10, e, 2.2)


## A cartoon scowl: brows low at the inner ends.
func _draw_brows(h: Vector2, r: float) -> void:
	var e := WorldPalette.eye()
	var y := -maxf(r * 0.42, 6.5)
	if look_eyes in ["mono", "cyclops"]:
		draw_line(h + Vector2(-6, y - 2), h + Vector2(0, y + 1.5), e, 2.4)
		draw_line(h + Vector2(0, y + 1.5), h + Vector2(6, y - 2), e, 2.4)
		return
	var d := r * 0.42
	for sx in [-1.0, 1.0]:
		draw_line(h + Vector2(sx * (d + 4.5), y - 2.5), h + Vector2(sx * (d - 3.5), y + 1.5), e, 2.4)


## What floats around the agent: Zs asleep, steam and an anger mark when something broke,
## sparkles after a PASS, a question mark while it waits for you, code and a sweat drop at work.
func _draw_mood_fx(font: Font, mood: String, h: Vector2, r: float, at_desk: Vector2, typing: bool) -> void:
	var top := h + Vector2(0, -r)
	match mood:
		"sleeping":
			for i in 3:
				var k := fmod(_t * 0.33 + float(i) / 3.0, 1.0)
				var p := top + Vector2(r * 0.45 + k * 16.0, -2.0 - k * 30.0)
				draw_string(font, p, "Z" if i == 1 else "z", HORIZONTAL_ALIGNMENT_LEFT, -1, int(11.0 + k * 11.0), Color(WorldPalette.violet(), sin(k * PI)))
		"angry":
			draw_circle(h, r * 0.95, Color(1.0, 0.2, 0.2, 0.1 + 0.08 * sin(_t * 8.0)))
			var vc := top + Vector2(r * 0.78, 3)
			var vs := 1.0 + 0.25 * sin(_t * 9.0)
			for q in [Vector2(-1, -1), Vector2(1, -1), Vector2(1, 1), Vector2(-1, 1)]:
				var ang := atan2(-q.y, -q.x)
				draw_arc(vc + q * 2.8 * vs, 2.6 * vs, ang - 0.9, ang + 0.9, 8, Color("#ff2d2d"), 1.8)
			for i in 2:
				var sx := -1.0 if i == 0 else 1.0
				var k := fmod(_t * 0.9 + float(i) * 0.5, 1.0)
				var p := h + Vector2(sx * (r + 2.0 + k * 7.0), -r * 0.35 - k * 18.0)
				draw_circle(p, 2.5 + k * 3.5, Color(1.0, 1.0, 1.0, (1.0 - k) * 0.9) if not WorldPalette.light else Color(0.72, 0.76, 0.82, (1.0 - k) * 0.9))
		"happy":
			var spots := [Vector2(-r - 7, -r * 0.3), Vector2(r + 8, -r * 0.6), Vector2(r * 0.2, -r - 12), Vector2(-r * 0.6, -r - 6)]
			for i in spots.size():
				var tw := 0.5 + 0.5 * sin(_t * 5.0 + float(i) * 1.7)
				_star(h + (spots[i] as Vector2), 2.0 + tw * 5.0, Color(1.0, 0.82, 0.25, 0.35 + 0.65 * tw))
		"waiting":
			var qp := top + Vector2(r * 0.55, -6.0 + sin(_t * 4.0) * 3.0)
			draw_string(font, qp, "?", HORIZONTAL_ALIGNMENT_LEFT, -1, 22, WorldPalette.gold())
		"working":
			if typing:
				var glyphs := ["{ }", "</>", ";", "=>"]
				for i in 2:
					var k := fmod(_t * 0.55 + float(i) * 0.5, 1.0)
					var gi := int(floor(_t * 0.55 + float(i) * 0.5)) % glyphs.size()
					var p := at_desk + Vector2(33 + float(i) * 8.0, -28.0 - k * 26.0)
					draw_string(font, p, String(glyphs[gi]), HORIZONTAL_ALIGNMENT_LEFT, -1, 10, Color(WorldPalette.ink(color), (1.0 - k) * 0.9))
			var sk := fmod(_t * 0.4, 1.0)
			if sk > 0.55:
				var u := (sk - 0.55) / 0.45
				var dp := h + Vector2(-r - 2.0, -r * 0.2 + u * 16.0)
				var drop := PackedVector2Array([dp + Vector2(0, -5), dp + Vector2(2.6, 0), dp + Vector2(0, 2.6), dp + Vector2(-2.6, 0)])
				draw_colored_polygon(drop, Color(0.5, 0.84, 1.0, sin(u * PI)))


func _star(c: Vector2, k: float, col: Color) -> void:
	var pts := PackedVector2Array()
	for i in 8:
		var a := PI * 0.25 * float(i) - PI * 0.5
		var rr := k if i % 2 == 0 else k * 0.32
		pts.append(c + Vector2(cos(a), sin(a)) * rr)
	draw_colored_polygon(pts, col)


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
			_shape(_semi(h + Vector2(0, -r * 0.3), r + 1), cc)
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
			_shape(pts, bc)
			_ball(h + Vector2(-1, -r * 1.22), 2.2, bc)
		"hardhat":
			_shape(_semi(h + Vector2(0, -r * 0.22), r + 2), gold)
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
			_shape(pts2, gold)
			draw_circle(Vector2(h.x, y - 12), 1.8, red)
		"monocle":
			draw_arc(h + Vector2(d, -1), 5.5, 0, TAU, 16, gold, 1.8)
			draw_line(h + Vector2(d + 4, 3), h + Vector2(r * 0.7, r + 6), Color(gold, 0.8), 1.0)
		"scarf":
			var sc := Color.from_hsv(fmod(col.h + 0.5, 1.0), 0.65, 0.88)
			_box(Rect2(Vector2(h.x - r * 0.95, neck - 2), Vector2(r * 1.9, 6)), sc, 3)
			_box(Rect2(Vector2(h.x + r * 0.25, neck + 2), Vector2(5, 13)), sc.darkened(0.1), 2)
		"horns":
			var hc := Color("#f2e6c9")
			for s in [-1.0, 1.0]:
				_shape(PackedVector2Array([h + Vector2(s * r * 0.35, -r * 0.8), h + Vector2(s * r * 0.95, -r * 1.55),
					h + Vector2(s * r * 0.8, -r * 0.7)]), hc)
		"bow":
			var bw := Color("#ff6fa8")
			var b := h + Vector2(r * 0.45, -r * 0.88)
			_shape(PackedVector2Array([b, b + Vector2(-9, -6), b + Vector2(-9, 6)]), bw)
			_shape(PackedVector2Array([b, b + Vector2(9, -6), b + Vector2(9, 6)]), bw)
			_ball(b, 2.6, bw.darkened(0.15))
		"flower":
			var f := h + Vector2(-r * 0.5, -r * 0.9)
			var sway := sin(_t * 1.8) * 0.15
			for i in 5:
				var a := TAU * float(i) / 5.0 + sway
				_ball(f + Vector2(cos(a), sin(a)) * 4.2, 3.2, Color("#fff4fb"))
			_ball(f, 2.8, gold)
		"partyhat":
			var top := h + Vector2(r * 0.2, -r * 2.1)
			var base_l := h + Vector2(-r * 0.55, -r * 0.78)
			var base_r := h + Vector2(r * 0.75, -r * 0.62)
			_shape(PackedVector2Array([base_l, top, base_r]), Color("#7b61ff"))
			draw_line(base_l.lerp(top, 0.4), base_r.lerp(top, 0.4), Color("#ffd23f"), 2.0)
			draw_line(base_l.lerp(top, 0.7), base_r.lerp(top, 0.7), Color("#3ddc97"), 2.0)
			_ball(top, 3.0, Color("#ff5d8f"))
		"goggles":
			draw_line(h + Vector2(-r - 1, -r * 0.45), h + Vector2(r + 1, -r * 0.45), Color("#3b3b46"), 3.0)
			for s in [-1.0, 1.0]:
				var g := h + Vector2(s * d, -r * 0.55)
				_ball(g, 5.6, Color("#c9a227"))
				draw_circle(g, 4.0, Color("#7fd6ff", 0.85))
				draw_circle(g + Vector2(-1.4, -1.6), 1.2, Color(1, 1, 1, 0.9))


func _draw_core(font: Font, busy: bool) -> void:
	var r := 46.0 + sin(_t * 2.0) * 2.0
	var ac := WorldPalette.accent()
	draw_circle(Vector2.ZERO, r + 18, Color(ac, 0.05))
	draw_arc(Vector2.ZERO, r + 10, _t * 0.6, _t * 0.6 + PI * 1.4, 48, Color(ac, 0.5), 1.5)
	draw_arc(Vector2.ZERO, r, 0, TAU, 64, Color(ac, 0.9), 2.0)
	draw_circle(Vector2.ZERO, r * 0.92, Color(WorldPalette.gold(), 0.16 if busy else 0.05))
	# The queen of all the monsters holds court in the core, in her current mood.
	_soft = look_style != "flat"
	var mood := current_mood()
	var bob := sin(_t * 1.6) * 1.5
	var shake := 0.0
	var tilt := 0.0
	match mood:
		"happy":
			bob = -absf(sin(_t * 7.0)) * 7.0
		"angry":
			if fmod(_t, 1.4) < 0.55:
				shake = sin(_t * 60.0) * 2.0
		"sleeping":
			bob = 2.0 + sin(_t * 1.3) * 1.2
			tilt = -0.07
		"waiting":
			tilt = sin(_t * 2.6) * 0.05
	var popped := _t - _pop_t
	var pop := 1.0 + (0.12 * sin(popped / 0.38 * PI) * (1.0 - popped / 0.38) if popped < 0.38 else 0.0)
	var k := 1.25 * pop
	var origin := Vector2(shake, 40.0 + bob)
	var body_col := WorldPalette.ink(color)
	if mood == "angry":
		body_col = body_col.lerp(Color(1.0, 0.25, 0.2), 0.18 + 0.1 * sin(_t * 8.0))
	draw_set_transform(origin, tilt, Vector2(k, k))
	var f := _draw_body(Vector2(0, -30), body_col, busy)
	var h: Vector2 = f["head"]
	var hr: float = f["r"]
	var blink := 1.0 if fmod(_t, 4.3) > 0.12 else 0.2
	if (mood == "sleeping" or mood == "happy") and look_eyes != "visor":
		_draw_mood_eyes(h, hr, mood)
	else:
		_draw_eyes(h, hr, blink, body_col)
	if mood == "angry":
		_draw_brows(h, hr)
	_draw_face(h, hr, mood)
	_draw_accessory(h, hr, float(f["neck"]), body_col)
	draw_set_transform(Vector2.ZERO, 0.0, Vector2.ONE)
	var hw := origin + h * k
	_draw_mood_fx(font, mood, hw, hr * k, Vector2(0, 200), false)
	if popped < 1.6:
		_draw_emote(mood, hw + Vector2(hr * k * 0.9, -hr * k - 22), popped)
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
