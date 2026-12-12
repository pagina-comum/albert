extends Node2D
## Heads-up display on its own CanvasLayer: the followed run (status, iteration, token budget),
## the board totals, the dispatcher and usage-limit state, a ticker of recent events, the
## selected agent with its look customiser, and the sleep overlay while a usage limit is in
## force. Colors come from WorldPalette, so the HUD follows the theme.

var world: Node = null
var connected: bool = false
var selected: Variant = null
var _t: float = 0.0

var CYAN := Color(0.13, 0.83, 0.93)
var GOLD := Color(1.0, 0.69, 0.0)
var DIM := Color(0.36, 0.48, 0.54)
var TEXT := Color(0.81, 0.91, 0.95)
var VIOLET := Color(0.69, 0.48, 1.0)
var RED := Color(1.0, 0.36, 0.36)
var GREEN := Color(0.18, 0.84, 0.48)
## Customiser buttons drawn this frame: [Rect2, part, step]; part "reset" resets the look.
var _buttons: Array = []
var _back: Rect2 = Rect2() # the team view's "all teams" button, drawn this frame
var _look_msg: String = ""
var _look_msg_until: float = 0.0
const LOOK_PARTS := [["body", "BODY"], ["eyes", "EYES"], ["accessory", "WEARS"], ["color", "COLOR"]]
const COLUMNS := ["backlog", "ready", "in_progress", "review", "needs_you", "done", "blocked"]
## Short enough for a 56px column at 8px: the long names used to be cut mid-word.
const COLUMN_LABELS := {"in_progress": "DOING", "needs_you": "YOU"}


func _process(delta: float) -> void:
	_t += delta
	queue_redraw()


func _draw() -> void:
	if world == null or not (world.get("_gallery_rows") as Array).is_empty():
		return
	CYAN = WorldPalette.accent()
	GOLD = WorldPalette.gold()
	DIM = WorldPalette.dim()
	TEXT = WorldPalette.text()
	VIOLET = WorldPalette.violet()
	RED = WorldPalette.red()
	GREEN = WorldPalette.green()
	_buttons.clear()
	_back = Rect2()
	var font := ThemeDB.fallback_font
	var vp := get_viewport_rect().size
	if String(world.get("mode")) == "overview":
		_draw_overview(font, vp)
		return
	var run_id: String = world.get("focus_run")
	var progress: Dictionary = world.get("progress").get(run_id, {})
	var status := String(progress.get("status", ""))

	# sleep overlay first, so the panels stay readable over it
	var wake_ms := _sleep_until(progress)
	if wake_ms > 0.0:
		draw_rect(Rect2(Vector2.ZERO, vp), WorldPalette.sleep_veil())
		var left := maxf(0.0, wake_ms / 1000.0 - Time.get_unix_time_from_system())
		var zz := "Z z z"
		for i in 3:
			var y := fmod(_t * 18.0 + i * 40.0, 120.0)
			draw_string(font, Vector2(vp.x / 2.0 + 60 + i * 14, vp.y / 2.0 - 40 - y), "z", HORIZONTAL_ALIGNMENT_LEFT, -1, 18 + i * 6, Color(VIOLET, 1.0 - y / 120.0))
		draw_string(font, Vector2(0, vp.y / 2.0 + 150), "USAGE LIMIT  :  SLEEPING", HORIZONTAL_ALIGNMENT_CENTER, vp.x, 22, VIOLET)
		draw_string(font, Vector2(0, vp.y / 2.0 + 178), "resumes the same chunk in %s" % _fmt_secs(left), HORIZONTAL_ALIGNMENT_CENTER, vp.x, 14, TEXT)
		draw_string(font, Vector2(0, vp.y / 2.0 + 200), zz, HORIZONTAL_ALIGNMENT_CENTER, vp.x, 12, DIM)

	# top-left: title (or the open team with a way back), connection, followed run
	_panel(Rect2(16, 14, 430, 104))
	var team := String(world.get("team_project"))
	var title := WorldBrand.name.to_upper() + "  OFFICE"
	var tx0 := 30.0
	if team != "" and world.get("overview") != null:
		_back = Rect2(26, 22, 92, 22)
		draw_rect(_back, Color(CYAN, 0.14))
		draw_rect(_back, CYAN, false, 1.2)
		draw_string(font, _back.position + Vector2(0, 15), "‹  ALL TEAMS", HORIZONTAL_ALIGNMENT_CENTER, _back.size.x, 10, CYAN)
		var room: Dictionary = world.get("team_room")
		title = String(room.get("name", team)).to_upper()
		tx0 = 130.0
	draw_string(font, Vector2(tx0, 38), title, HORIZONTAL_ALIGNMENT_LEFT, 220, 15, CYAN)
	# the dot follows the title, whatever the name's length
	var tx := tx0 + minf(font.get_string_size(title, HORIZONTAL_ALIGNMENT_LEFT, -1, 15).x, 220.0)
	draw_circle(Vector2(tx + 14, 33), 4, GOLD if connected else RED)
	draw_string(font, Vector2(tx + 24, 38), "LIVE" if connected else "OFFLINE", HORIZONTAL_ALIGNMENT_LEFT, -1, 11, GOLD if connected else RED)
	draw_string(font, Vector2(30, 62), run_id if run_id != "" else ("no run right now: the team is between cards" if team != "" else "no runs yet"), HORIZONTAL_ALIGNMENT_LEFT, 300, 12, TEXT)
	draw_string(font, Vector2(340, 62), status.to_upper(), HORIZONTAL_ALIGNMENT_RIGHT, 92, 12, _status_color(status))
	var spent := float(progress.get("tokens_spent", 0))
	var budget: Dictionary = progress.get("budget", {}) if progress.get("budget") is Dictionary else {}
	var cap := float(budget.get("max_tokens", 0))
	draw_string(font, Vector2(30, 84), "iteration %s   tokens %s%s" % [str(int(progress.get("iteration", 0))) if progress.get("iteration") != null else "-", _fmt_k(spent), (" / " + _fmt_k(cap)) if cap > 0 else ""], HORIZONTAL_ALIGNMENT_LEFT, -1, 11, DIM)
	if cap > 0:
		var w := 400.0
		draw_rect(Rect2(30, 94, w, 5), Color(CYAN, 0.12))
		var k := clampf(spent / cap, 0.0, 1.0)
		draw_rect(Rect2(30, 94, w * k, 5), GOLD if k < 0.85 else RED)
	var hint := "ESC: all teams   ENTER: chat   CLICK: a card or an agent   T: theme" if team != "" else "TAB: next run   CLICK: inspect and restyle agent   T: theme"
	draw_string(font, Vector2(30, 112), hint, HORIZONTAL_ALIGNMENT_LEFT, -1, 9, DIM)
	var run: Dictionary = world.call("_focused_run")
	if run.get("customer_id") != null and run.get("project_id") != null:
		var bg: Dictionary = run.get("background", {}) if run.get("background") is Dictionary else {}
		var where := "%s / %s" % [String(run["customer_id"]), String(run["project_id"])]
		if bg.has("preset"):
			where += "   floor: %s%s" % [String(bg.get("image")) if bg.get("image") != null else String(bg["preset"]), " (%s)" % String(bg.get("source", "")) if bg.get("source") != null else ""]
		draw_string(font, Vector2(30, 84), where, HORIZONTAL_ALIGNMENT_RIGHT, 400, 10, DIM)

	# top-right: board totals and dispatcher
	var bx := vp.x - 446
	_panel(Rect2(bx, 14, 430, 74))
	draw_string(font, Vector2(bx + 14, 36), "BOARD", HORIZONTAL_ALIGNMENT_LEFT, -1, 11, CYAN)
	var counts: Dictionary = world.get("board_counts")
	if team != "":
		counts = (world.get("team_room") as Dictionary).get("counts", counts)
	var cx := bx + 14
	for col in COLUMNS:
		var n := int(counts.get(col, 0))
		var c := GOLD if col == "needs_you" and n > 0 else (CYAN if col == "in_progress" and n > 0 else DIM)
		draw_string(font, Vector2(cx, 58), str(n), HORIZONTAL_ALIGNMENT_CENTER, 56, 16, c)
		draw_string(font, Vector2(cx, 74), str(COLUMN_LABELS.get(col, col.to_upper())), HORIZONTAL_ALIGNMENT_CENTER, 56, 8, DIM)
		cx += 58
	var d: Dictionary = world.get("dispatcher")
	var dtext := "DISPATCHER OFF"
	var dcol := DIM
	if d.get("present", false):
		dtext = "DISPATCHER UP" if d.get("alive", false) else "DISPATCHER DOWN"
		dcol = GREEN if d.get("alive", false) else RED
	draw_string(font, Vector2(bx + 120, 36), dtext, HORIZONTAL_ALIGNMENT_LEFT, -1, 10, dcol)
	if d.get("rate_limit") is Dictionary and not d["rate_limit"].get("expired", false):
		draw_string(font, Vector2(bx + 260, 36), "USAGE LIMIT", HORIZONTAL_ALIGNMENT_LEFT, -1, 10, VIOLET)

	# bottom-left: ticker (a team's room has its chat instead)
	var desk: Node = world.get("desk")
	var in_team := desk != null and (desk as Node2D).visible
	var ticker: Array = [] if in_team else world.get("ticker")
	var ty := vp.y - 22.0 - ticker.size() * 16.0
	if ticker.size() > 0:
		_panel(Rect2(16, ty - 20, 560, ticker.size() * 16.0 + 30))
	for i in ticker.size():
		draw_string(font, Vector2(30, ty + i * 16.0), String(ticker[i]), HORIZONTAL_ALIGNMENT_LEFT, 530, 11, Color(TEXT, 1.0 - i * 0.12))

	# bottom-right: selected agent, and its look customiser
	if selected != null and is_instance_valid(selected):
		var a: Node2D = selected
		var custom := String(a.get("agent_name")) != "albert"
		var r := _sel_rect(vp, custom)
		_panel(r)
		if custom:
			_draw_customiser(font, a, Rect2(r.position + Vector2(0, 134), Vector2(r.size.x, 80)))
		draw_string(font, r.position + Vector2(14, 24), String(a.get("display_name")).to_upper(), HORIZONTAL_ALIGNMENT_LEFT, -1, 13, a.get("color"))
		draw_string(font, r.position + Vector2(220, 24), "%s  %s" % [String(a.get("agent_class")), String(a.get("model"))], HORIZONTAL_ALIGNMENT_RIGHT, 196, 10, DIM)
		var spans: Dictionary = a.get("open_spans")
		var y := 48.0
		if spans.is_empty():
			draw_string(font, r.position + Vector2(14, y), "idle", HORIZONTAL_ALIGNMENT_LEFT, -1, 11, DIM)
			y += 18
		for k in spans:
			var s: Dictionary = spans[k]
			var age := Time.get_unix_time_from_system() - float(s.get("since", 0))
			draw_string(font, r.position + Vector2(14, y), "%s  (%s)" % [String(s.get("summary", "")), _fmt_secs(age)], HORIZONTAL_ALIGNMENT_LEFT, 400, 11, TEXT)
			y += 18
			if y > 100:
				break
		var thought := String(a.get("last_thought"))
		if thought != "":
			draw_string(font, r.position + Vector2(14, 122), "> " + thought, HORIZONTAL_ALIGNMENT_LEFT, 400, 10, VIOLET)


## The bird's-eye HUD: what the whole office is doing, and what each face means.
func _draw_overview(font: Font, vp: Vector2) -> void:
	var ov: Node = world.get("overview")
	var data: Dictionary = ov.get("data") if ov != null else {}
	var t: Dictionary = data.get("totals", {})
	_panel(Rect2(16, 14, 600, 104))
	var title := WorldBrand.name.to_upper() + "  OFFICE"
	WorldBrand.draw_mark(self, Vector2(40, 34), 24.0)
	draw_string(font, Vector2(58, 40), title, HORIZONTAL_ALIGNMENT_LEFT, -1, 17, CYAN)
	var tx := 58.0 + font.get_string_size(title, HORIZONTAL_ALIGNMENT_LEFT, -1, 17).x
	draw_circle(Vector2(tx + 14, 34), 4, GOLD if connected else RED)
	draw_string(font, Vector2(tx + 24, 39), "LIVE" if connected else "OFFLINE", HORIZONTAL_ALIGNMENT_LEFT, -1, 11, GOLD if connected else RED)
	draw_string(font, Vector2(tx + 80, 39), "ALL TEAMS", HORIZONTAL_ALIGNMENT_LEFT, -1, 11, DIM)
	var line := "%d teams   ·   %d at work   ·   %d need you   ·   %d asleep   ·   %d on a break" % [int(t.get("teams", 0)), int(t.get("working", 0)), int(t.get("needs_you", 0)), int(t.get("sleeping", 0)), int(t.get("lounge", 0))]
	draw_string(font, Vector2(30, 66), line, HORIZONTAL_ALIGNMENT_LEFT, -1, 13, TEXT)
	var d: Dictionary = data.get("dispatcher", {})
	var sub := "%d room%s running" % [int(t.get("running_rooms", 0)), "" if int(t.get("running_rooms", 0)) == 1 else "s"]
	sub += "   ·   dispatcher " + ("up" if d.get("alive", false) else "not running")
	if d.get("limited", false):
		sub += "   ·   usage limit: everyone sleeps until it resets"
	draw_string(font, Vector2(30, 88), sub, HORIZONTAL_ALIGNMENT_LEFT, 570, 11, DIM)
	draw_string(font, Vector2(30, 110), "CLICK a room to walk in   HOVER an agent to see what it is doing   T: theme", HORIZONTAL_ALIGNMENT_LEFT, -1, 9, DIM)
	# legend: what each face means
	var lx := vp.x - 446
	_panel(Rect2(lx, 14, 430, 74))
	draw_string(font, Vector2(lx + 14, 34), "MOODS", HORIZONTAL_ALIGNMENT_LEFT, -1, 11, CYAN)
	var moods := [["WORKING", GOLD, "working"], ["WAITING", GOLD, "waiting"], ["FAILED", RED, "angry"], ["PASSED", GREEN, "happy"], ["ASLEEP", VIOLET, "sleeping"], ["IDLE", DIM, "idle"]]
	for i in moods.size():
		var x := lx + 14 + (i % 3) * 140
		var y := 56 + (i / 3) * 20
		var n := int(t.get(moods[i][2], 0)) if moods[i][2] != "waiting" else int(t.get("waiting", 0))
		draw_circle(Vector2(x + 5, y - 4), 4, moods[i][1])
		draw_string(font, Vector2(x + 16, y), "%s  %d" % [moods[i][0], n], HORIZONTAL_ALIGNMENT_LEFT, -1, 10, TEXT)


func _draw_customiser(font: Font, a: Node2D, r: Rect2) -> void:
	draw_line(r.position + Vector2(14, 0), r.position + Vector2(r.size.x - 14, 0), Color(CYAN, 0.2), 1.0)
	draw_string(font, r.position + Vector2(14, 15), "LOOK", HORIZONTAL_ALIGNMENT_LEFT, -1, 10, CYAN)
	var look: Dictionary = a.call("look")
	var x := r.position.x + 14.0
	var y := r.position.y + 36.0
	for part in LOOK_PARTS:
		var w := 96.0
		var box := Rect2(x, y, w, 22)
		draw_rect(box, Color(CYAN, 0.06))
		draw_rect(box, Color(CYAN, 0.3), false, 1.0)
		var prev := Rect2(x, y, 16, 22)
		var next := Rect2(x + w - 16, y, 16, 22)
		draw_string(font, prev.position + Vector2(4, 15), "<", HORIZONTAL_ALIGNMENT_LEFT, -1, 12, CYAN)
		draw_string(font, next.position + Vector2(4, 15), ">", HORIZONTAL_ALIGNMENT_LEFT, -1, 12, CYAN)
		draw_string(font, Vector2(x + 16, y - 3), part[1], HORIZONTAL_ALIGNMENT_LEFT, -1, 8, DIM)
		draw_string(font, Vector2(x + 16, y + 15), String(look.get(part[0], "")), HORIZONTAL_ALIGNMENT_CENTER, w - 32, 10, TEXT)
		_buttons.append([prev, part[0], -1])
		_buttons.append([next, part[0], 1])
		x += w + 4
	var reset := Rect2(r.position.x + 14, r.position.y + 62, 52, 14)
	draw_string(font, reset.position + Vector2(0, 11), "RESET", HORIZONTAL_ALIGNMENT_LEFT, -1, 9, DIM)
	_buttons.append([reset, "reset", 0])
	# soft (shaded, rounded, expressive) or flat (the original crisp shapes)
	var style := Rect2(r.position.x + 330, r.position.y + 4, 86, 16)
	draw_rect(style, Color(CYAN, 0.06))
	draw_rect(style, Color(CYAN, 0.3), false, 1.0)
	draw_string(font, style.position + Vector2(0, 12), "STYLE: " + String(look.get("style", "soft")).to_upper(), HORIZONTAL_ALIGNMENT_CENTER, style.size.x, 9, TEXT)
	_buttons.append([style, "style", 1])
	if _look_msg != "" and _t < _look_msg_until:
		draw_string(font, r.position + Vector2(80, 73), _look_msg, HORIZONTAL_ALIGNMENT_LEFT, 330, 9, GOLD if _look_msg != "saved" else GREEN)


## Called by the world before it treats a click as picking an agent. True if a HUD button
## took the click.
func handle_click(pos: Vector2) -> bool:
	if _back.has_area() and _back.has_point(pos):
		world.call("show_overview")
		return true
	if selected == null or not is_instance_valid(selected):
		return false
	for b in _buttons:
		if (b[0] as Rect2).has_point(pos):
			_apply_button(selected, String(b[1]), int(b[2]))
			return true
	# clicks inside the panel never deselect the agent
	var vp := get_viewport_rect().size
	return _sel_rect(vp, true).has_point(pos)


## The selected agent's panel: bottom right, or bottom middle in a team's room where the
## team chat holds the corner.
func _sel_rect(vp: Vector2, custom: bool) -> Rect2:
	var desk: Node = world.get("desk")
	var x := vp.x - 446
	if desk != null and (desk as Node2D).visible:
		x = 600.0
	return Rect2(x, vp.y - (230 if custom else 150), 430, 214 if custom else 134)


func _apply_button(bot: Node2D, part: String, step: int) -> void:
	var msg: String
	if part == "reset":
		msg = await world.call("reset_look", bot)
	else:
		msg = await world.call("change_look", bot, part, step)
	_look_msg = msg
	_look_msg_until = _t + 3.0


func _panel(r: Rect2) -> void:
	draw_rect(r, WorldPalette.panel_fill())
	draw_rect(r, Color(CYAN, 0.25), false, 1.0)
	var b := 10.0
	draw_line(r.position, r.position + Vector2(b, 0), Color(CYAN, 0.8), 1.0)
	draw_line(r.position, r.position + Vector2(0, b), Color(CYAN, 0.8), 1.0)
	draw_line(r.end, r.end - Vector2(b, 0), Color(CYAN, 0.8), 1.0)
	draw_line(r.end, r.end - Vector2(0, b), Color(CYAN, 0.8), 1.0)


func _sleep_until(progress: Dictionary) -> float:
	var rl: Variant = null
	if String(progress.get("status", "")) == "sleeping":
		rl = progress.get("rate_limit")
	var d: Dictionary = world.get("dispatcher")
	if rl == null and d.get("rate_limit") is Dictionary and not d["rate_limit"].get("expired", false):
		rl = d["rate_limit"]
	if not (rl is Dictionary):
		return 0.0
	var iso := String(rl.get("wake_at", rl.get("resets_at", "")))
	if iso == "":
		return 0.0
	return Time.get_unix_time_from_datetime_string(iso.substr(0, 19)) * 1000.0


func _status_color(s: String) -> Color:
	match s:
		"running":
			return CYAN
		"sleeping":
			return VIOLET
		"done", "converged":
			return GREEN
		"checkpoint", "awaiting_deploy_approval":
			return GOLD
		"failed", "stuck", "budget_exhausted", "stopped":
			return RED
	return DIM


static func _fmt_k(n: float) -> String:
	if n >= 1000000.0:
		return "%.1fM" % (n / 1000000.0)
	if n >= 1000.0:
		return "%.0fk" % (n / 1000.0)
	return str(int(n))


static func _fmt_secs(s: float) -> String:
	if s < 60.0:
		return "%ds" % int(s)
	if s < 3600.0:
		return "%dm" % int(s / 60.0)
	return "%dh %02dm" % [int(s / 3600.0), int(fmod(s, 3600.0) / 60.0)]
