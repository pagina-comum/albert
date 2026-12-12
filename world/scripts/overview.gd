extends Node2D
## The Office from above: every project is a room, grouped by customer, with its team at
## their desks acting out what they are doing (working, asleep, waiting on you, angry, happy).
## Each room has a name plate, a status badge, a little whiteboard of its board and a ticker
## of what the team is doing now. Click a room to walk into it (main.gd opens the team view).
##
## Data: /api/office (harness/runtime/_office.mjs), polled while this view is up. Agents here
## are ordinary AgentBots, scaled down and pinned to the mood the office data gives them, so
## looks and moods match the team view and the console exactly.

signal team_selected(customer: String, project: String)

const AgentBotScript := preload("res://scripts/agent.gd")
const AREA := Rect2(28, 132, 1544, 748)
const GAP := 22.0
const GROUP_HEADER := 30.0
const GROUP_GAP := 12.0
const BAND := 58.0 # name plate and whiteboard along the room's top wall
const TICKER := 24.0
const WALL := 7.0
const POLL_SECONDS := 3.0
const STATUS_TEXT := {
	"running": "RUNNING", "needs_you": "NEEDS YOU", "paused": "PAUSED", "sleeping": "ASLEEP",
	"blocked": "BLOCKED", "ready": "READY", "idle": "QUIET",
}
const WALL_COLUMNS := [["ready", "READY"], ["in_progress", "DOING"], ["needs_you", "YOU"], ["done", "DONE"]]

var world: Node = null
var data: Dictionary = {}
var rooms: Array = [] # [{rect, customer, project, room}]
var groups: Array = [] # [{label, sub, y, x}]
var _bots: Dictionary = {} # "customer/project/agent" -> AgentBot
var _nooks: Dictionary = {} # "customer/project" -> Rect2 of the room's lounge corner
const NOOK_KINDS := ["sofa", "coffee", "books", "beanbag", "armchair", "foosball"]
var _hover := ""
var _hover_bot: AgentBot = null
var _t := 0.0
var _poll := 0.0
var _loading := false
var _tip: Node2D


func _ready() -> void:
	_tip = Node2D.new()
	_tip.z_index = 30
	add_child(_tip)
	_tip.draw.connect(_draw_tip)


func _process(delta: float) -> void:
	_t += delta
	# polled while hidden too, slower: the open team view reads its room from here
	_poll -= delta
	if _poll <= 0.0 and not _loading:
		_poll = POLL_SECONDS if visible else POLL_SECONDS * 2.0
		refresh()
	if not visible:
		return
	_update_hover()
	queue_redraw()
	_tip.queue_redraw()


func refresh() -> void:
	if world == null or world.get("api") == null:
		return
	_loading = true
	var d: Variant = await world.get("api").get_json("/api/office")
	_loading = false
	if d is Dictionary:
		data = d
		_layout()


## The room a team view should show: the office's entry for customer/project, or {}.
func room(customer: String, project: String) -> Dictionary:
	for c in data.get("customers", []):
		if c is Dictionary and String(c.get("id", "")) == customer:
			for p in c.get("projects", []):
				if p is Dictionary and String(p.get("id", "")) == project:
					return p
	return {}


## Rooms for the room under pos: "customer/project", or "" for the floor between rooms.
func room_at(pos: Vector2) -> String:
	for r in rooms:
		if (r["rect"] as Rect2).has_point(pos):
			return "%s/%s" % [r["customer"], r["project"]]
	return ""


func click(pos: Vector2) -> bool:
	var key := room_at(pos)
	if key == "":
		return false
	var parts := key.split("/")
	team_selected.emit(parts[0], parts[1])
	return true


# ---------------------------------------------------------------- layout

## Picks the column count that gives the roomiest rooms for this many projects, with each
## customer starting its own row under a header.
func _layout() -> void:
	var gs: Array = []
	for c in data.get("customers", []):
		if c is Dictionary and (c.get("projects", []) as Array).size() > 0:
			gs.append(c)
	var best_cols := 1
	var best_score := -1.0
	var best_w := 0.0
	var best_h := 0.0
	for cols in range(1, 7):
		var rows := 0
		for g in gs:
			rows += ceili(float((g["projects"] as Array).size()) / cols)
		if rows == 0:
			break
		var w := (AREA.size.x - (cols - 1) * GAP) / cols
		var h := (AREA.size.y - gs.size() * GROUP_HEADER - maxf(0, gs.size() - 1) * GROUP_GAP - (rows - gs.size()) * GAP) / rows
		h = minf(h, 360.0)
		if w < 220.0 or h < 150.0:
			continue
		var score := minf(w / 1.55, h)
		# ties go to fewer, wider rooms: the floor fills edge to edge
		if score > best_score + 1.0:
			best_score = score
			best_cols = cols
			best_w = w
			best_h = h
	if best_score < 0.0:
		best_cols = 6
		best_w = (AREA.size.x - 5 * GAP) / 6.0
		best_h = 150.0
	rooms.clear()
	groups.clear()
	var y := AREA.position.y
	var seen: Dictionary = {}
	for g in gs:
		var label := String(g.get("name", g.get("id", ""))).to_upper()
		groups.append({"label": label, "sub": _group_sub(g), "y": y, "paused": bool(g.get("paused", false))})
		y += GROUP_HEADER
		var ps: Array = g["projects"]
		for i in ps.size():
			var col := i % best_cols
			if col == 0 and i > 0:
				y += best_h + GAP
			var rc := Rect2(AREA.position.x + col * (best_w + GAP), y, best_w, best_h)
			var p: Dictionary = ps[i]
			rooms.append({"rect": rc, "customer": String(g.get("id")), "project": String(p.get("id")), "room": p})
			_place_team(rc, String(g.get("id")), p, seen)
		y += best_h + GROUP_GAP
	# agents whose room or team changed leave
	for k in _bots.keys():
		if not seen.has(k):
			(_bots[k] as Node).queue_free()
			_bots.erase(k)


func _group_sub(g: Dictionary) -> String:
	var ps: Array = g.get("projects", [])
	var working := 0
	var people := 0
	for p in ps:
		for m in (p as Dictionary).get("team", []):
			people += 1
			if String((m as Dictionary).get("state", "")) == "working":
				working += 1
	var s := "%d project%s  ·  %d agent%s" % [ps.size(), "" if ps.size() == 1 else "s", people, "" if people == 1 else "s"]
	if working > 0:
		s += "  ·  %d at work" % working
	if bool(g.get("paused", false)):
		s += "  ·  PAUSED"
	return s


## Desks in rows under the band; the agent scale follows the cell so big teams still fit.
func _place_team(rc: Rect2, customer: String, p: Dictionary, seen: Dictionary) -> void:
	var everyone: Array = p.get("team", [])
	var room_key := "%s/%s" % [customer, String(p.get("id"))]
	_nooks.erase(room_key)
	if everyone.is_empty():
		return
	var inner := Rect2(rc.position + Vector2(WALL + 10, WALL + BAND + 4), rc.size - Vector2(2 * WALL + 20, 2 * WALL + BAND + TICKER + 8))
	# Agents with no open cards left sit in the room's lounge corner; the rest keep their desks.
	var team: Array = everyone.filter(func(m: Variant) -> bool: return not bool((m as Dictionary).get("lounge", false)))
	var resting: Array = everyone.filter(func(m: Variant) -> bool: return bool((m as Dictionary).get("lounge", false)))
	if not resting.is_empty():
		var nw := clampf(inner.size.x * (0.42 if team.is_empty() else 0.3), 96.0, 230.0)
		if team.is_empty():
			nw = inner.size.x
		var nook := Rect2(Vector2(inner.end.x - nw, inner.position.y + 6), Vector2(nw, inner.size.y - 6))
		_nooks[room_key] = nook
		inner.size.x -= nw + 6
		_place_resting(nook, customer, p, resting, seen)
	var n := team.size()
	if n == 0:
		return
	var cols := clampi(ceili(sqrt(float(n) * inner.size.x / maxf(inner.size.y, 1.0))), 1, n)
	var rows := ceili(float(n) / cols)
	var cw := inner.size.x / cols
	var ch := inner.size.y / rows
	var s := clampf(minf(cw / 128.0, ch / 120.0), 0.36, 0.78)
	for i in n:
		var m: Dictionary = team[i]
		var name := String(m.get("agent", ""))
		var key := "%s/%s/%s" % [customer, String(p.get("id")), name]
		seen[key] = true
		var row := i / cols
		var col := i % cols
		var in_row := mini(cols, n - row * cols)
		# center short last rows
		var x0 := inner.position.x + (inner.size.x - in_row * cw) / 2.0
		var pos := Vector2(x0 + (col + 0.5) * cw, inner.position.y + (row + 0.5) * ch + 34.0 * s)
		var bot: AgentBot = _bots.get(key)
		if bot == null:
			bot = AgentBotScript.new()
			var cls: String = world.call("_class_of", name, "guest")
			bot.setup(name, cls, "", world.call("class_color", cls), pos)
			var looks: Dictionary = world.get("looks")
			if looks.has(name):
				bot.set_look(looks[name])
			add_child(bot)
			_bots[key] = bot
		bot.show_desk = true
		bot.activity = ""
		bot.todos = int(m.get("todos", -1))
		if bot.home != pos and bot.position != Vector2.ZERO and bot.get_meta("placed", false):
			bot.home = pos
			bot.stroll_to(pos) # back from the lounge corner
		else:
			bot.home = pos
			bot.position = pos
		bot.set_meta("placed", true)
		bot.scale = Vector2(s, s)
		bot.pinned_mood = String(m.get("state", "idle"))
		bot.set_meta("why", String(m.get("why", "")) if m.get("why") != null else "")
		bot.set_meta("room", "%s/%s" % [customer, String(p.get("id"))])


## The lounge corner: a rug and a little sofa, with each resting agent at its own spot. They
## stroll over from their desk when their last card is done, and back when one arrives.
func _place_resting(nook: Rect2, customer: String, p: Dictionary, resting: Array, seen: Dictionary) -> void:
	var n := resting.size()
	var cols := clampi(int(nook.size.x / 70.0), 1, n)
	var rows := ceili(float(n) / cols)
	var cw := nook.size.x / cols
	var ch := (nook.size.y - 18.0) / rows
	var s := clampf(minf(cw / 92.0, ch / 84.0), 0.32, 0.6)
	for i in n:
		var m: Dictionary = resting[i]
		var name := String(m.get("agent", ""))
		var key := "%s/%s/%s" % [customer, String(p.get("id")), name]
		seen[key] = true
		var pos := nook.position + Vector2((i % cols + 0.5) * cw, 18.0 + (i / cols + 0.5) * ch + 26.0 * s)
		var bot: AgentBot = _bots.get(key)
		if bot == null:
			bot = AgentBotScript.new()
			var cls: String = world.call("_class_of", name, "guest")
			bot.setup(name, cls, "", world.call("class_color", cls), pos)
			var looks: Dictionary = world.get("looks")
			if looks.has(name):
				bot.set_look(looks[name])
			add_child(bot)
			_bots[key] = bot
		var st := String(m.get("state", "idle"))
		bot.show_desk = false
		bot.todos = 0
		bot.activity = "sofa" if st == "sleeping" else String(NOOK_KINDS[(i + absi(hash(name))) % NOOK_KINDS.size()])
		if bot.get_meta("placed", false) and bot.home != pos:
			bot.home = pos
			bot.stroll_to(pos)
		else:
			bot.home = pos
			bot.position = pos
		bot.set_meta("placed", true)
		bot.scale = Vector2(s, s)
		bot.pinned_mood = st
		bot.set_meta("why", ("on a break: no open cards" if m.get("why") == null else String(m.get("why"))))
		bot.set_meta("room", "%s/%s" % [customer, String(p.get("id"))])


func _draw_nook(font: Font, r: Rect2) -> void:
	var L := WorldPalette.light
	draw_rect(r, Color(0.78, 0.62, 0.42, 0.35) if L else Color(0.36, 0.26, 0.17, 0.45))
	for i in int(r.size.x / 14.0):
		draw_line(Vector2(r.position.x + i * 14.0, r.position.y), Vector2(r.position.x + i * 14.0, r.end.y), Color(0, 0, 0, 0.05), 1.0)
	var rug := r.grow(-10)
	rug.position.y += 14
	rug.size.y -= 16
	draw_rect(rug, Color(0.17, 0.35, 0.67, 0.35) if L else Color(0.17, 0.35, 0.67, 0.4))
	draw_rect(rug.grow(-4), Color(1, 1, 1, 0.25), false, 1.0)
	draw_string(font, r.position + Vector2(6, 12), "LOUNGE", HORIZONTAL_ALIGNMENT_LEFT, -1, 9, Color(WorldPalette.text(), 0.6))
	# a small plant in the corner
	var pc := Vector2(r.end.x - 10, r.position.y + 12)
	draw_rect(Rect2(pc + Vector2(-4, 0), Vector2(8, 7)), Color("#b5643c"))
	for a in [-0.8, -0.3, 0.2, 0.7]:
		draw_line(pc, pc + Vector2(sin(a + sin(_t + a) * 0.08), -cos(a)) * 9.0, Color("#3f9a5a"), 2.0)


## Looks changed in the console or the customiser: every office copy of that agent follows.
func restyle(name: String, look: Dictionary) -> void:
	for k in _bots:
		if String(k).ends_with("/" + name):
			(_bots[k] as AgentBot).set_look(look)


func _update_hover() -> void:
	var mp := get_global_mouse_position()
	_hover = room_at(mp)
	_hover_bot = null
	var best := 26.0
	for b in _bots.values():
		var bot := b as AgentBot
		var d := (bot.position + Vector2(0, -30) * bot.scale.y).distance_to(mp)
		if d < best:
			best = d
			_hover_bot = bot


# ---------------------------------------------------------------- drawing

func _draw() -> void:
	var font := ThemeDB.fallback_font
	var vp := get_viewport_rect().size
	var L := WorldPalette.light
	# the building's floor between rooms: a corridor carpet with a faint tile grid
	draw_rect(Rect2(Vector2.ZERO, vp), Color(0.90, 0.91, 0.92) if L else Color(0.02, 0.035, 0.05))
	var line := Color(0, 0, 0, 0.035) if L else Color(1, 1, 1, 0.025)
	for x in range(0, int(vp.x), 48):
		draw_line(Vector2(x, 0), Vector2(x, vp.y), line, 1.0)
	for y in range(0, int(vp.y), 48):
		draw_line(Vector2(0, y), Vector2(vp.x, y), line, 1.0)
	if rooms.is_empty():
		var msg := "Loading the office..." if data.is_empty() else "No customers yet. Add one on the BOARD tab, then its projects appear here as rooms."
		draw_string(font, Vector2(0, vp.y / 2.0), msg, HORIZONTAL_ALIGNMENT_CENTER, vp.x, 16, WorldPalette.dim())
		return
	for g in groups:
		var gy: float = g["y"]
		draw_string(font, Vector2(AREA.position.x + 2, gy + 19), String(g["label"]), HORIZONTAL_ALIGNMENT_LEFT, -1, 15, WorldPalette.accent())
		var lw := font.get_string_size(String(g["label"]), HORIZONTAL_ALIGNMENT_LEFT, -1, 15).x
		draw_string(font, Vector2(AREA.position.x + lw + 16, gy + 19), String(g["sub"]), HORIZONTAL_ALIGNMENT_LEFT, -1, 11, WorldPalette.dim())
		draw_line(Vector2(AREA.position.x, gy + 26), Vector2(AREA.end.x, gy + 26), Color(WorldPalette.accent(), 0.18), 1.0)
	for r in rooms:
		_draw_room(font, r["rect"], r["room"], "%s/%s" % [r["customer"], r["project"]] == _hover)


func _floor_colors(bg: Dictionary) -> Array:
	var L := WorldPalette.light
	var preset := String(bg.get("preset", "grid")) if bg.get("preset") != null else "grid"
	var base: Color
	var accent: Color
	match preset:
		"office":
			base = Color(0.93, 0.86, 0.75) if L else Color(0.13, 0.095, 0.065)
			accent = Color(0.80, 0.70, 0.56) if L else Color(0.19, 0.14, 0.095)
		"garden":
			base = Color(0.86, 0.94, 0.84) if L else Color(0.04, 0.10, 0.06)
			accent = Color(0.74, 0.88, 0.72) if L else Color(0.07, 0.15, 0.09)
		"night":
			base = Color(0.84, 0.86, 0.95) if L else Color(0.03, 0.035, 0.09)
			accent = Color(0.76, 0.78, 0.92) if L else Color(0.06, 0.07, 0.15)
		"blueprint":
			base = Color(0.86, 0.91, 0.98) if L else Color(0.04, 0.10, 0.21)
			accent = Color(0.74, 0.83, 0.95) if L else Color(0.08, 0.16, 0.30)
		"dots":
			base = Color(0.97, 0.97, 0.96) if L else Color(0.035, 0.05, 0.07)
			accent = Color(0.85, 0.86, 0.86) if L else Color(0.09, 0.11, 0.14)
		_:
			base = Color(0.96, 0.965, 0.97) if L else Color(0.035, 0.055, 0.075)
			accent = Color(0.89, 0.90, 0.91) if L else Color(0.06, 0.085, 0.11)
	var tint: Variant = bg.get("tint")
	if tint != null and String(tint).begins_with("#"):
		var t := Color(String(tint))
		base = base.lerp(t, 0.16 if L else 0.10)
		accent = accent.lerp(t, 0.22 if L else 0.14)
	return [preset, base, accent]


func _status_color(s: String) -> Color:
	match s:
		"running":
			return WorldPalette.green()
		"needs_you":
			return WorldPalette.gold()
		"paused", "idle":
			return WorldPalette.dim()
		"sleeping":
			return WorldPalette.violet()
		"blocked":
			return WorldPalette.red()
		"ready":
			return WorldPalette.accent()
	return WorldPalette.dim()


func _draw_room(font: Font, rc: Rect2, p: Dictionary, hover: bool) -> void:
	var L := WorldPalette.light
	var status := String(p.get("status", "idle"))
	var sc := _status_color(status)
	var fc: Array = _floor_colors(p.get("background", {}) if p.get("background") is Dictionary else {})
	var preset: String = fc[0]
	var base: Color = fc[1]
	var acc: Color = fc[2]
	# drop shadow, then the floor
	draw_rect(Rect2(rc.position + Vector2(5, 7), rc.size), Color(0, 0, 0, 0.10 if L else 0.35))
	draw_rect(rc, base)
	var inner := rc.grow(-WALL)
	_floor_pattern(preset, inner, acc)
	var nk := "%s/%s" % [String(p.get("customer", "")), String(p.get("id", ""))]
	if _nooks.has(nk):
		_draw_nook(font, _nooks[nk])
	# warm light pooled on a room that is working
	if status == "running":
		var k := 0.5 + 0.5 * sin(_t * 2.0)
		draw_circle(inner.get_center() + Vector2(0, 20), minf(inner.size.x, inner.size.y) * 0.42, Color(WorldPalette.gold(), 0.035 + 0.02 * k))
	# the top wall's band: a name plate and a whiteboard
	var band := Rect2(inner.position, Vector2(inner.size.x, BAND))
	draw_rect(band, Color(1, 1, 1, 0.55) if L else Color(0.0, 0.0, 0.0, 0.28))
	draw_line(band.position + Vector2(0, BAND), band.position + Vector2(inner.size.x, BAND), Color(sc, 0.25), 1.0)
	var name := String(p.get("name", p.get("id", "")))
	draw_string(font, band.position + Vector2(10, 22), name, HORIZONTAL_ALIGNMENT_LEFT, inner.size.x * 0.5, 15, WorldPalette.text())
	draw_string(font, band.position + Vector2(10, 40), _room_line(p), HORIZONTAL_ALIGNMENT_LEFT, inner.size.x * 0.52, 10, WorldPalette.dim())
	_draw_core(band.position + Vector2(inner.size.x * 0.56, BAND / 2.0), status, p)
	_draw_whiteboard(font, Rect2(band.end.x - 172, band.position.y + 6, 164, BAND - 12), p)
	# ticker along the bottom: what the team is doing, in words
	var tick := _ticker_text(p)
	if tick != "":
		var tr := Rect2(inner.position.x, inner.end.y - TICKER, inner.size.x, TICKER)
		draw_rect(tr, Color(1, 1, 1, 0.6) if L else Color(0, 0, 0, 0.32))
		draw_string(font, tr.position + Vector2(10, 16), tick, HORIZONTAL_ALIGNMENT_LEFT, tr.size.x - 20, 10, Color(WorldPalette.text(), 0.85))
	# walls, with a door gap in the bottom wall
	var wall := Color(0.70, 0.73, 0.77) if L else Color(0.17, 0.22, 0.27)
	draw_rect(Rect2(rc.position, Vector2(rc.size.x, WALL)), wall)
	draw_rect(Rect2(rc.position, Vector2(WALL, rc.size.y)), wall)
	draw_rect(Rect2(Vector2(rc.end.x - WALL, rc.position.y), Vector2(WALL, rc.size.y)), wall)
	var door := 44.0
	var dx := rc.position.x + rc.size.x * 0.5 - door / 2.0
	draw_rect(Rect2(Vector2(rc.position.x, rc.end.y - WALL), Vector2(dx - rc.position.x, WALL)), wall)
	draw_rect(Rect2(Vector2(dx + door, rc.end.y - WALL), Vector2(rc.end.x - dx - door, WALL)), wall)
	draw_arc(Vector2(dx, rc.end.y - WALL), door, -PI / 2.0, 0.0, 12, Color(wall, 0.6), 1.0)
	# status: a glowing border for rooms that want attention, a badge for all
	if status == "needs_you" or status == "blocked":
		var k := 0.5 + 0.5 * sin(_t * 3.2)
		draw_rect(rc.grow(2), Color(sc, 0.35 + 0.4 * k), false, 2.5)
	if hover:
		draw_rect(rc.grow(3), WorldPalette.accent(), false, 2.0)
		var hint := "OPEN TEAM  ›"
		var hw := font.get_string_size(hint, HORIZONTAL_ALIGNMENT_LEFT, -1, 11).x + 18
		var hr := Rect2(Vector2(rc.end.x - hw - 12, rc.end.y - WALL - TICKER - 26), Vector2(hw, 20))
		draw_rect(hr, WorldPalette.accent())
		draw_string(font, hr.position + Vector2(9, 14), hint, HORIZONTAL_ALIGNMENT_LEFT, -1, 11, WorldPalette.floor_color())
	_badge(font, Vector2(rc.end.x - 10, rc.position.y - 9), STATUS_TEXT.get(status, status.to_upper()), sc, status == "running")
	# a room that cannot work wears a veil: hatched when paused, zzz when asleep
	if bool(p.get("paused", false)):
		var veil := Color(1, 1, 1, 0.35) if L else Color(0, 0, 0, 0.35)
		draw_rect(inner, veil)
		var hatch := Color(WorldPalette.dim(), 0.18)
		var step := 18.0
		var x := inner.position.x - inner.size.y
		while x < inner.end.x:
			var a := Vector2(maxf(x, inner.position.x), inner.position.y + maxf(0.0, inner.position.x - x))
			var b := Vector2(minf(x + inner.size.y, inner.end.x), inner.position.y + minf(inner.size.y, inner.end.x - x))
			draw_line(a, b, hatch, 1.0)
			x += step
		var why := String(p.get("paused_reason", "")) if p.get("paused_reason") != null else ""
		draw_string(font, Vector2(inner.position.x, inner.position.y + BAND + 18), "PAUSED" + ("  :  " + why if why != "" else ""), HORIZONTAL_ALIGNMENT_CENTER, inner.size.x, 11, WorldPalette.dim())
	elif status == "sleeping":
		for i in 3:
			var yy := fmod(_t * 14.0 + i * 22.0, 66.0)
			draw_string(font, Vector2(inner.end.x - 46 + i * 9, inner.position.y + BAND + 70 - yy), "z", HORIZONTAL_ALIGNMENT_LEFT, -1, 12 + i * 4, Color(WorldPalette.violet(), 1.0 - yy / 66.0))


func _floor_pattern(preset: String, r: Rect2, acc: Color) -> void:
	match preset:
		"office":
			# wooden planks, staggered
			var y := r.position.y
			var row := 0
			while y < r.end.y:
				draw_line(Vector2(r.position.x, y), Vector2(r.end.x, y), acc, 1.0)
				var x := r.position.x + (40.0 if row % 2 == 0 else 0.0)
				while x < r.end.x:
					draw_line(Vector2(x, y), Vector2(x, minf(y + 16.0, r.end.y)), acc, 1.0)
					x += 80.0
				y += 16.0
				row += 1
		"blueprint":
			var x := r.position.x
			while x < r.end.x:
				draw_line(Vector2(x, r.position.y), Vector2(x, r.end.y), acc, 1.0)
				x += 20.0
			var y2 := r.position.y
			while y2 < r.end.y:
				draw_line(Vector2(r.position.x, y2), Vector2(r.end.x, y2), acc, 1.0)
				y2 += 20.0
		"dots":
			var x := r.position.x + 8.0
			while x < r.end.x:
				var y3 := r.position.y + 8.0
				while y3 < r.end.y:
					draw_circle(Vector2(x, y3), 1.2, acc)
					y3 += 16.0
				x += 16.0
		"garden":
			var i := 0
			var x := r.position.x + 12.0
			while x < r.end.x:
				var y4 := r.position.y + 10.0 + float(i % 3) * 7.0
				while y4 < r.end.y:
					draw_line(Vector2(x, y4), Vector2(x - 2, y4 - 5), acc, 1.2)
					draw_line(Vector2(x, y4), Vector2(x + 2, y4 - 5), acc, 1.2)
					y4 += 26.0
				x += 22.0
				i += 1
		"night":
			var j := 0
			var x := r.position.x + 9.0
			while x < r.end.x:
				var y5 := r.position.y + 6.0 + float((j * 7) % 19)
				while y5 < r.end.y:
					draw_circle(Vector2(x, y5), 0.9, Color(acc, 0.9))
					y5 += 37.0
				x += 29.0
				j += 1
		_:
			# carpet tiles
			var x := r.position.x
			while x < r.end.x:
				draw_line(Vector2(x, r.position.y), Vector2(x, r.end.y), acc, 1.0)
				x += 40.0
			var y6 := r.position.y
			while y6 < r.end.y:
				draw_line(Vector2(r.position.x, y6), Vector2(r.end.x, y6), acc, 1.0)
				y6 += 40.0


func _room_line(p: Dictionary) -> String:
	var counts: Dictionary = p.get("counts", {})
	var parts: Array = []
	var working := 0
	for m in p.get("team", []):
		if String((m as Dictionary).get("state", "")) == "working":
			working += 1
	if working > 0:
		parts.append("%d at work" % working)
	var nyou := int(counts.get("needs_you", 0))
	if nyou > 0:
		parts.append("%d need%s you" % [nyou, "s" if nyou == 1 else ""])
	var ready := int(counts.get("ready", 0))
	if ready > 0:
		parts.append("%d ready" % ready)
	var blocked := int(counts.get("blocked", 0))
	if blocked > 0:
		parts.append("%d blocked" % blocked)
	if parts.is_empty():
		parts.append("%d in backlog" % int(counts.get("backlog", 0)))
	return "  ·  ".join(parts)


func _ticker_text(p: Dictionary) -> String:
	for m in p.get("team", []):
		var d := m as Dictionary
		if String(d.get("state", "")) == "working" and d.get("why") != null:
			return "› %s: %s" % [String(d.get("role", "")), String(d.get("why"))]
	var ny: Array = p.get("needs_you", [])
	if ny.size() > 0:
		var n := ny[0] as Dictionary
		return "? %s" % String(n.get("ask") if n.get("ask") != null else n.get("title", ""))
	for m in p.get("team", []):
		var d := m as Dictionary
		if d.get("why") != null and String(d.get("why")) != "":
			return "· %s: %s" % [String(d.get("role", "")), String(d.get("why"))]
	return ""


## A little orchestrator core: spins while the room's run works, with dashed lines out to
## every agent at work, so a busy room reads as busy from across the floor.
func _draw_core(c: Vector2, status: String, p: Dictionary) -> void:
	var live := status == "running"
	var col := WorldPalette.accent() if live else Color(WorldPalette.dim(), 0.6)
	draw_arc(c, 10, 0, TAU, 24, Color(col, 0.6), 1.5)
	var a := _t * (3.0 if live else 0.4)
	draw_arc(c, 14, a, a + 1.6, 12, col, 2.0)
	draw_arc(c, 14, a + PI, a + PI + 1.6, 12, col, 2.0)
	draw_circle(c, 4.0, WorldPalette.gold() if live else col)
	if not live:
		return
	var key := ""
	for r in rooms:
		if r["room"] == p:
			key = "%s/%s" % [r["customer"], r["project"]]
	for b in _bots.values():
		var bot := b as AgentBot
		if String(bot.get_meta("room", "")) == key and bot.pinned_mood == "working":
			var k := 0.5 + 0.5 * sin(_t * 4.0)
			draw_dashed_line(c, bot.position + Vector2(0, -30) * bot.scale.y, Color(WorldPalette.gold(), 0.25 + 0.2 * k), 1.2, 5.0)


func _draw_whiteboard(font: Font, r: Rect2, p: Dictionary) -> void:
	var L := WorldPalette.light
	draw_rect(r, Color(1, 1, 1, 0.96) if L else Color(0.86, 0.9, 0.93, 0.92))
	draw_rect(r, Color(0.55, 0.6, 0.66), false, 1.5)
	var counts: Dictionary = p.get("counts", {})
	var cw := r.size.x / WALL_COLUMNS.size()
	var colors := {"ready": WorldPalette.NAMED["sky"], "in_progress": WorldPalette.NAMED["amber"], "needs_you": WorldPalette.NAMED["coral"], "done": WorldPalette.NAMED["green"]}
	var ink := Color(0.15, 0.2, 0.26)
	for i in WALL_COLUMNS.size():
		var k: String = WALL_COLUMNS[i][0]
		var x := r.position.x + i * cw
		if i > 0:
			draw_line(Vector2(x, r.position.y + 3), Vector2(x, r.end.y - 3), Color(ink, 0.18), 1.0)
		draw_string(font, Vector2(x, r.position.y + 11), String(WALL_COLUMNS[i][1]), HORIZONTAL_ALIGNMENT_CENTER, cw, 8, Color(ink, 0.7))
		var n := int(counts.get(k, 0))
		# sticky notes, a few to a column; the count says the rest
		for j in mini(n, 4):
			var nx := x + 5 + (j % 2) * ((cw - 10) / 2.0)
			var ny := r.position.y + 15 + (j / 2) * 11
			draw_rect(Rect2(nx, ny, (cw - 14) / 2.0, 9), colors[k])
		if n > 4:
			draw_string(font, Vector2(x, r.end.y - 2), "+%d" % (n - 4), HORIZONTAL_ALIGNMENT_CENTER, cw, 8, Color(ink, 0.8))


func _badge(font: Font, top_right: Vector2, text: String, col: Color, pulse: bool) -> void:
	var w := font.get_string_size(text, HORIZONTAL_ALIGNMENT_LEFT, -1, 10).x + (26 if pulse else 16)
	var r := Rect2(top_right - Vector2(w, 0), Vector2(w, 18))
	draw_rect(r, WorldPalette.floor_color())
	draw_rect(r, Color(col, 0.16))
	draw_rect(r, col, false, 1.2)
	var x := r.position.x + 8
	if pulse:
		draw_circle(Vector2(x + 3, r.position.y + 9), 3.0 + 1.0 * sin(_t * 5.0), col)
		x += 11
	draw_string(font, Vector2(x, r.position.y + 13), text, HORIZONTAL_ALIGNMENT_LEFT, -1, 10, col)


## Hovering an agent says who it is and why it looks the way it does.
func _draw_tip() -> void:
	if not visible or _hover_bot == null:
		return
	var font := ThemeDB.fallback_font
	var bot := _hover_bot
	var title := "%s  ·  %s" % [bot.display_name.to_upper(), String(bot.pinned_mood).to_upper()]
	var why := String(bot.get_meta("why", ""))
	var w := maxf(font.get_string_size(title, HORIZONTAL_ALIGNMENT_LEFT, -1, 12).x, minf(font.get_string_size(why, HORIZONTAL_ALIGNMENT_LEFT, -1, 11).x, 340.0)) + 20
	var p := bot.position + Vector2(18, -70 * bot.scale.y - 50)
	var vp := get_viewport_rect().size
	p.x = clampf(p.x, 8, vp.x - w - 8)
	p.y = clampf(p.y, 8, vp.y - 60)
	var r := Rect2(p, Vector2(w, 46 if why != "" else 26))
	_tip.draw_rect(r, WorldPalette.bubble_fill())
	_tip.draw_rect(r, Color(bot.color, 0.9), false, 1.5)
	_tip.draw_string(font, p + Vector2(10, 18), title, HORIZONTAL_ALIGNMENT_LEFT, -1, 12, WorldPalette.ink(bot.color))
	if why != "":
		_tip.draw_string(font, p + Vector2(10, 36), why, HORIZONTAL_ALIGNMENT_LEFT, w - 20, 11, WorldPalette.text())
