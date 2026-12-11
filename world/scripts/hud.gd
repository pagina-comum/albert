extends Node2D
## Heads-up display on its own CanvasLayer: the followed run (status, iteration, token budget),
## the board totals, the dispatcher and usage-limit state, a ticker of recent events, the
## selected agent, and the sleep overlay while a usage limit is in force.

var world: Node = null
var connected: bool = false
var selected: Variant = null
var _t: float = 0.0

const CYAN := Color(0.13, 0.83, 0.93)
const GOLD := Color(1.0, 0.69, 0.0)
const DIM := Color(0.36, 0.48, 0.54)
const TEXT := Color(0.81, 0.91, 0.95)
const VIOLET := Color(0.69, 0.48, 1.0)
const COLUMNS := ["backlog", "ready", "in_progress", "review", "needs_you", "done", "blocked"]
## Short enough for a 56px column at 8px: the long names used to be cut mid-word.
const COLUMN_LABELS := {"in_progress": "DOING", "needs_you": "YOU"}


func _process(delta: float) -> void:
	_t += delta
	queue_redraw()


func _draw() -> void:
	if world == null:
		return
	var font := ThemeDB.fallback_font
	var vp := get_viewport_rect().size
	var run_id: String = world.get("focus_run")
	var progress: Dictionary = world.get("progress").get(run_id, {})
	var status := String(progress.get("status", ""))

	# sleep overlay first, so the panels stay readable over it
	var wake_ms := _sleep_until(progress)
	if wake_ms > 0.0:
		draw_rect(Rect2(Vector2.ZERO, vp), Color(0.0, 0.0, 0.02, 0.55))
		var left := maxf(0.0, wake_ms / 1000.0 - Time.get_unix_time_from_system())
		var zz := "Z z z"
		for i in 3:
			var y := fmod(_t * 18.0 + i * 40.0, 120.0)
			draw_string(font, Vector2(vp.x / 2.0 + 60 + i * 14, vp.y / 2.0 - 40 - y), "z", HORIZONTAL_ALIGNMENT_LEFT, -1, 18 + i * 6, Color(VIOLET, 1.0 - y / 120.0))
		draw_string(font, Vector2(0, vp.y / 2.0 + 150), "USAGE LIMIT  :  SLEEPING", HORIZONTAL_ALIGNMENT_CENTER, vp.x, 22, VIOLET)
		draw_string(font, Vector2(0, vp.y / 2.0 + 178), "resumes the same chunk in %s" % _fmt_secs(left), HORIZONTAL_ALIGNMENT_CENTER, vp.x, 14, TEXT)
		draw_string(font, Vector2(0, vp.y / 2.0 + 200), zz, HORIZONTAL_ALIGNMENT_CENTER, vp.x, 12, DIM)

	# top-left: title, connection, followed run
	_panel(Rect2(16, 14, 430, 104))
	draw_string(font, Vector2(30, 38), "ALBERT  WORLD", HORIZONTAL_ALIGNMENT_LEFT, -1, 15, CYAN)
	draw_circle(Vector2(176, 33), 4, GOLD if connected else Color(1.0, 0.36, 0.36))
	draw_string(font, Vector2(186, 38), "LIVE" if connected else "OFFLINE", HORIZONTAL_ALIGNMENT_LEFT, -1, 11, GOLD if connected else Color(1.0, 0.36, 0.36))
	draw_string(font, Vector2(30, 62), run_id if run_id != "" else "no runs yet", HORIZONTAL_ALIGNMENT_LEFT, 300, 12, TEXT)
	draw_string(font, Vector2(340, 62), status.to_upper(), HORIZONTAL_ALIGNMENT_RIGHT, 92, 12, _status_color(status))
	var spent := float(progress.get("tokens_spent", 0))
	var budget: Dictionary = progress.get("budget", {}) if progress.get("budget") is Dictionary else {}
	var cap := float(budget.get("max_tokens", 0))
	draw_string(font, Vector2(30, 84), "iteration %s   tokens %s%s" % [str(int(progress.get("iteration", 0))) if progress.get("iteration") != null else "-", _fmt_k(spent), (" / " + _fmt_k(cap)) if cap > 0 else ""], HORIZONTAL_ALIGNMENT_LEFT, -1, 11, DIM)
	if cap > 0:
		var w := 400.0
		draw_rect(Rect2(30, 94, w, 5), Color(CYAN, 0.12))
		var k := clampf(spent / cap, 0.0, 1.0)
		draw_rect(Rect2(30, 94, w * k, 5), GOLD if k < 0.85 else Color(1.0, 0.36, 0.36))
	draw_string(font, Vector2(30, 112), "TAB: next run   CLICK: inspect agent", HORIZONTAL_ALIGNMENT_LEFT, -1, 9, DIM)

	# top-right: board totals and dispatcher
	var bx := vp.x - 446
	_panel(Rect2(bx, 14, 430, 74))
	draw_string(font, Vector2(bx + 14, 36), "BOARD", HORIZONTAL_ALIGNMENT_LEFT, -1, 11, CYAN)
	var counts: Dictionary = world.get("board_counts")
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
		dcol = Color(0.18, 0.84, 0.48) if d.get("alive", false) else Color(1.0, 0.36, 0.36)
	draw_string(font, Vector2(bx + 120, 36), dtext, HORIZONTAL_ALIGNMENT_LEFT, -1, 10, dcol)
	if d.get("rate_limit") is Dictionary and not d["rate_limit"].get("expired", false):
		draw_string(font, Vector2(bx + 260, 36), "USAGE LIMIT", HORIZONTAL_ALIGNMENT_LEFT, -1, 10, VIOLET)

	# bottom-left: ticker
	var ticker: Array = world.get("ticker")
	var ty := vp.y - 22.0 - ticker.size() * 16.0
	if ticker.size() > 0:
		_panel(Rect2(16, ty - 20, 560, ticker.size() * 16.0 + 30))
	for i in ticker.size():
		draw_string(font, Vector2(30, ty + i * 16.0), String(ticker[i]), HORIZONTAL_ALIGNMENT_LEFT, 530, 11, Color(TEXT, 1.0 - i * 0.12))

	# bottom-right: selected agent
	if selected != null and is_instance_valid(selected):
		var a: Node2D = selected
		var r := Rect2(vp.x - 446, vp.y - 150, 430, 134)
		_panel(r)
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


func _panel(r: Rect2) -> void:
	draw_rect(r, Color(0.02, 0.04, 0.07, 0.86))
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
			return Color(0.18, 0.84, 0.48)
		"checkpoint", "awaiting_deploy_approval":
			return GOLD
		"failed", "stuck", "budget_exhausted", "stopped":
			return Color(1.0, 0.36, 0.36)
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
