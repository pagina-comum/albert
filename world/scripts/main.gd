extends Node2D
## Albert World: the office. Lays out one desk per agent by class (planner, producers, critics,
## maintainers, guests), with A.L.B.E.R.T. as the core in the middle, then animates the run
## store's live events:
##   span start   -> a gold packet flies from the parent (or the core) to the agent; it works
##   span end     -> a packet flies back colored by result; the agent stamps PASS or FAIL
##   critic spans -> the critic walks to the desk of the agent who produced that task
##   thought      -> a speech bubble with the agent's one-line narration
##   run.sleeping -> lights dim, ZZZ, and a countdown to the usage-limit reset
## Tab cycles which run the HUD follows; click an agent to see what it is doing.

const AgentBotScript := preload("res://scripts/agent.gd")
const PacketScript := preload("res://scripts/packet.gd")
const HudScript := preload("res://scripts/hud.gd")

const CORE := Vector2(800, 440)
const CLASS_COLORS := {
	"orchestrator": Color(0.13, 0.83, 0.93),
	"planner": Color(0.13, 0.83, 0.93),
	"producer": Color(0.96, 0.70, 0.0),
	"critic": Color(0.69, 0.48, 1.0),
	"maintainer": Color(0.18, 0.84, 0.48),
	"guest": Color(0.36, 0.48, 0.54),
}
const PRODUCERS := ["loop-worker", "loop-designer", "loop-data-scientist", "loop-researcher", "loop-devops", "refactor-worker"]
const CRITICS := ["loop-verifier-dev", "loop-qa", "loop-skeptic-research", "code-reviewer", "security-reviewer", "performance-reviewer"]
const MAINTAINERS := ["loop-cleanup", "loop-scribe", "doc-writer", "codebase-locator"]
const STRUCTURAL := ["wake", "chunk.run"]
## Your seat: chat messages travel from here to the core, replies and PRs come back here.
const YOU := Vector2(180, 650)
const TERMINAL := ["done", "converged", "stopped", "failed", "budget_exhausted", "stuck"]

var api: AlbertApi
var hud: Node2D
var agents: Dictionary = {} # name -> AgentBot
var task_owner: Dictionary = {} # task id -> producer agent name
var span_actor: Dictionary = {} # span id -> actor (to route the return packet)
var span_checks: Dictionary = {} # critic span id -> producer whose work it judges
var runs: Array = []
var focus_run: String = ""
var progress: Dictionary = {} # run id -> progress dict
var board_counts: Dictionary = {}
var dispatcher: Dictionary = {}
var ticker: Array = []
var _guest_slots: int = 0
var _t: float = 0.0
var _you_text: String = ""
var _you_until: float = 0.0
var _you_color: Color = Color(0.13, 0.83, 0.93)


func _ready() -> void:
	api = AlbertApi.new()
	add_child(api)
	api.event_received.connect(_on_event)
	api.connection_changed.connect(func(ok: bool) -> void: hud.set("connected", ok))
	var layer := CanvasLayer.new()
	add_child(layer)
	hud = HudScript.new()
	layer.add_child(hud)
	hud.set("world", self)
	_spawn("albert", "orchestrator", "session")
	await _load_snapshot()
	# --screenshot=<file.png> [--after=<seconds>]: render, save one frame and quit. Used by the
	# docs and by CI-style checks that the world draws real data, not by people.
	for arg in OS.get_cmdline_user_args():
		if arg.begins_with("--screenshot="):
			var after := 4.0
			for a2 in OS.get_cmdline_user_args():
				if a2.begins_with("--after="):
					after = float(a2.substr(8))
			await get_tree().create_timer(after).timeout
			var img := get_viewport().get_texture().get_image()
			img.save_png(arg.substr(13))
			print("albert-world: screenshot saved to ", arg.substr(13), " (", agents.size(), " agents, ", runs.size(), " runs)")
			get_tree().quit()


func _process(delta: float) -> void:
	_t += delta
	_layout_bubbles(delta)
	queue_redraw()


# Panels the bubbles must stay off: top HUD, board strip, ticker.
const BUBBLE_KEEP_OUT := [Rect2(0, 0, 410, 112), Rect2(1030, 0, 410, 84), Rect2(0, 770, 530, 130)]

## Older bubbles keep their place; each newer one takes the nearest offset that clears every
## earlier bubble, every name label and the HUD panels. Ties go to the smallest move, so a
## lone bubble never moves at all.
func _layout_bubbles(delta: float) -> void:
	var speaking: Array = []
	for a in agents.values():
		if a.has_bubble():
			speaking.append(a)
		else:
			a.bubble_shift = Vector2.ZERO
	speaking.sort_custom(func(x, y): return x.bubble_since < y.bubble_since)
	var labels: Array = [] # [owner, rect]: a speaker may cover its own label, never another's
	for a in agents.values():
		if a.agent_name != "albert":
			labels.append([a, a.label_rect()])
			labels.append([a, a.body_rect()])
	var view := Rect2(Vector2(4, 4), get_viewport_rect().size - Vector2(8, 8))
	var placed: Array = []
	for a in speaking:
		var base: Rect2 = a.bubble_rect()
		var dy := base.size.y + 8.0
		var best := Vector2.ZERO
		var best_cost := INF
		for dx in [0.0, -60.0, 60.0, -120.0, 120.0, -180.0, 180.0]:
			for k in [0, -1, 1, -2, 2]:
				var off := Vector2(dx, k * dy)
				var r := Rect2(base.position + off, base.size)
				if not view.encloses(r):
					continue
				var cost := absf(dx) + absf(off.y)
				for o in placed:
					if o.intersects(r):
						cost += 10000.0
				for o in labels:
					if o[0] != a and o[1].intersects(r):
						cost += 600.0
				for o in BUBBLE_KEEP_OUT:
					if o.intersects(r):
						cost += 3000.0
				if cost < best_cost:
					best_cost = cost
					best = off
		# A fresh bubble lands in its clear spot at once; one that is already up glides, so a
		# neighbour starting to talk never makes it jump.
		if Time.get_ticks_msec() / 1000.0 - a.bubble_since < 0.2:
			a.bubble_shift = best
		else:
			a.bubble_shift = a.bubble_shift.lerp(best, minf(1.0, delta * 16.0))
		# Later bubbles avoid where this one IS, not where it is heading, so a bubble still
		# gliding (its speaker walking) is never overlapped mid-move.
		placed.append(Rect2(base.position + a.bubble_shift, base.size))


# ---------------------------------------------------------------- layout

func _home_for(agent_name: String, cls: String) -> Vector2:
	if agent_name == "albert":
		return CORE
	if agent_name == "loop-planner":
		return Vector2(330, 250)
	var i := PRODUCERS.find(agent_name)
	if i >= 0:
		return Vector2(510 + i * 135, 220)
	i = CRITICS.find(agent_name)
	if i >= 0:
		return Vector2(1300 + (i % 2) * 160, 220 + (i / 2) * 175)
	i = MAINTAINERS.find(agent_name)
	if i >= 0:
		return Vector2(690 + i * 160, 750)
	# Unknown agents (another team's reviewers, a new role) get a guest desk instead of vanishing.
	var slot := _guest_slots
	_guest_slots += 1
	return Vector2(200 + (slot % 2) * 150, 460 + slot / 2 * 110)


func _class_of(agent_name: String, fallback: String) -> String:
	if agent_name == "albert":
		return "orchestrator"
	if agent_name == "loop-planner":
		return "planner"
	if PRODUCERS.has(agent_name):
		return "producer"
	if CRITICS.has(agent_name):
		return "critic"
	if MAINTAINERS.has(agent_name):
		return "maintainer"
	return fallback if CLASS_COLORS.has(fallback) else "guest"


func _spawn(agent_name: String, cls: String, model: String) -> AgentBot:
	if agents.has(agent_name):
		return agents[agent_name]
	var a: AgentBot = AgentBotScript.new()
	var c := _class_of(agent_name, cls)
	a.setup(agent_name, c, model, CLASS_COLORS.get(c, CLASS_COLORS["guest"]), _home_for(agent_name, c))
	var pi := PRODUCERS.find(agent_name)
	if pi >= 0 or agent_name == "loop-planner":
		a.bubble_below = true
		a.bubble_stagger = 58.0 if pi >= 0 and pi % 2 == 1 else 0.0
	add_child(a)
	agents[agent_name] = a
	return a


func _agent(actor: String) -> AgentBot:
	var n := actor.strip_edges()
	if n == "" or n == "controller" or n == "chief" or n == "albert":
		n = "albert"
	if not agents.has(n):
		return _spawn(n, "guest", "")
	return agents[n]


# ---------------------------------------------------------------- snapshot

func _load_snapshot() -> void:
	var roster: Variant = await api.get_json("/api/roster")
	if roster is Dictionary and roster.has("agents"):
		for a in roster["agents"]:
			if a is Dictionary:
				_spawn(String(a.get("name", "")), String(a.get("class", "guest")), String(a.get("model", "")))
	await _load_runs()
	await _load_workspace()
	var d: Variant = await api.get_json("/api/dispatcher")
	if d is Dictionary:
		dispatcher = d


func _load_runs() -> void:
	var r: Variant = await api.get_json("/api/runs")
	if not (r is Dictionary):
		return
	runs = r.get("runs", [])
	for arg in OS.get_cmdline_user_args():
		if arg.begins_with("--run=") and focus_run == "":
			focus_run = arg.substr(6)
	if focus_run == "" or not runs.any(func(x: Variant) -> bool: return x is Dictionary and x.get("id") == focus_run):
		var active: Variant = r.get("active_run_id")
		focus_run = String(active) if active != null else (String(runs[0].get("id")) if runs.size() > 0 else "")
	if focus_run != "":
		await _restore_run(focus_run)


## Bring the office to the state the trace says it is in: open spans mean agents at work now.
func _restore_run(run_id: String) -> void:
	span_checks.clear()
	for a in agents.values():
		(a as AgentBot).clear_spans()
	var detail: Variant = await api.get_json("/api/runs/" + run_id.uri_encode())
	if detail is Dictionary:
		progress[run_id] = detail.get("progress", {})
	var trace: Variant = await api.get_json("/api/runs/" + run_id.uri_encode() + "/trace")
	if not (trace is Dictionary):
		return
	for s in trace.get("spans", []):
		if not (s is Dictionary):
			continue
		var actor := String(s.get("actor", ""))
		span_actor[String(s.get("span_id", ""))] = actor
		if s.get("task_id") != null and String(s.get("name", "")) == "producer.run":
			task_owner[String(s.get("task_id"))] = actor
		if bool(s.get("open", false)) and String(s.get("status", "")) == "open" and not STRUCTURAL.has(String(s.get("name", ""))):
			_agent(actor).begin_span(String(s.get("span_id")), String(s.get("summary", "")), String(s.get("target", "")), _walk_target_for(actor, s))
	for m in trace.get("marks", []):
		if m is Dictionary and String(m.get("type", "")) == "thought":
			_agent(String(m.get("actor", ""))).last_thought = String(m.get("summary", ""))
	# Agents at work say their latest thought on arrival, so a freshly opened world is not mute.
	for a in agents.values():
		var bot := a as AgentBot
		if bot.is_busy() and bot.last_thought != "":
			bot.say(bot.last_thought)


func _load_workspace() -> void:
	var ws: Variant = await api.get_json("/api/workspace")
	board_counts = {}
	if ws is Dictionary:
		for p in ws.get("projects", []):
			if p is Dictionary:
				var counts: Dictionary = p.get("counts", {})
				for k in counts:
					board_counts[k] = int(board_counts.get(k, 0)) + int(counts[k])


# ---------------------------------------------------------------- live events

func _on_event(kind: String, data: Variant) -> void:
	match kind:
		"init":
			if data is Dictionary and data.get("dispatcher") is Dictionary:
				dispatcher = data["dispatcher"]
			_load_runs()
		"harness":
			if data is Dictionary:
				_on_harness(data)
		"state":
			if data is Dictionary and data.get("run_id") != null and data.get("progress") is Dictionary:
				progress[String(data["run_id"])] = data["progress"]
			elif data is Dictionary and data.get("index") is Dictionary:
				_load_runs()
		"board", "workspace":
			_load_workspace()
		"dispatcher":
			if data is Dictionary:
				dispatcher = data


func _on_harness(ev: Dictionary) -> void:
	var type := String(ev.get("type", ""))
	var actor := String(ev.get("actor", ""))
	var target := String(ev.get("target", ""))
	var phase := String(ev.get("phase", ""))
	var span_id := String(ev.get("span_id", ""))
	var summary := String(ev.get("summary", ""))
	var run_id := String(ev.get("run_id", ""))
	_push_ticker(ev)
	# The office shows one run. Another run's events only reach the ticker, unless the focused
	# run has finished: then the world follows the run that is actually working.
	if run_id != "" and focus_run != "" and run_id != focus_run:
		var fp: Dictionary = progress.get(focus_run, {})
		if not TERMINAL.has(String(fp.get("status", ""))):
			return
		focus_run = run_id
		await _restore_run(run_id)
	if type == "chat.msg":
		_packet(YOU, CORE, Color(0.13, 0.83, 0.93))
		_you_say(summary, Color(0.13, 0.83, 0.93))
		return
	if type == "chat.reply":
		_packet(CORE, YOU, Color(0.18, 0.84, 0.48))
		_agent("albert").say(summary)
		return
	if type == "pr.opened":
		_packet(CORE, YOU, Color(1.0, 0.69, 0.0))
		_you_say(summary, Color(1.0, 0.69, 0.0))
		_agent("albert").say(summary)
		return
	if type == "run.done" or type == "run.completed":
		var dp: Dictionary = progress.get(run_id, {})
		dp["status"] = "done"
		progress[run_id] = dp
		_agent("albert").say(summary)
		return
	if phase == "start" and not STRUCTURAL.has(type):
		var who := _agent(actor)
		span_actor[span_id] = actor
		if type == "producer.run" and ev.get("task_id") != null:
			task_owner[String(ev["task_id"])] = actor
		var parent_actor := String(span_actor.get(String(ev.get("parent_id", "")), "albert"))
		_packet(_agent(parent_actor).home, who.home, Color(1.0, 0.69, 0.0))
		who.begin_span(span_id, summary, target, _walk_target_for(actor, ev))
		if CRITICS.has(actor):
			var owner_name := _owner_for(ev)
			if owner_name != "" and owner_name != actor:
				span_checks[span_id] = owner_name
	elif phase == "end" and not STRUCTURAL.has(type):
		var who2 := _agent(actor if actor != "" else String(span_actor.get(span_id, "")))
		var status := String(ev.get("span_status", "ok"))
		who2.end_span(span_id, status)
		# The verdict also lands on the desk of the work it judged: the critic walks home
		# straight away, and a FAIL read only at the critic's desk loses whose work failed.
		if span_checks.has(span_id):
			var checked := _agent(String(span_checks[span_id]))
			span_checks.erase(span_id)
			if status == "ok":
				checked.stamp("PASS", Color(0.18, 0.84, 0.48))
			elif status != "rate_limited" and status != "":
				checked.stamp(status.to_upper(), Color(1.0, 0.36, 0.36))
		var col := Color(0.18, 0.84, 0.48) if status == "ok" else (Color(0.69, 0.48, 1.0) if status == "rate_limited" else Color(1.0, 0.36, 0.36))
		_packet(who2.position, CORE, col)
	elif type == "thought":
		_agent(actor).say(summary)
	elif type.ends_with(".dispatched"):
		# Pre-2.0 telemetry: a dispatch with no span. Light the agent until its result arrives.
		var w := _agent(target)
		_packet(CORE, w.home, Color(1.0, 0.69, 0.0))
		w.begin_span("legacy:" + target, summary, String(ev.get("task_id", "")))
	elif type.ends_with(".result") and phase == "":
		var w2 := _agent(actor)
		w2.end_span("legacy:" + actor, "ok" if summary.to_upper().contains("PASS") else ("fail" if summary.to_upper().contains("FAIL") else ""))
		_packet(w2.home, CORE, Color(0.18, 0.84, 0.48))
	elif type == "run.sleeping" or type == "run.resumed" or type == "run.stopped":
		if run_id != "":
			var p: Dictionary = progress.get(run_id, {})
			p["status"] = "sleeping" if type == "run.sleeping" else ("running" if type == "run.resumed" else p.get("status", ""))
			if ev.get("data") is Dictionary and ev["data"].has("wake_at"):
				p["rate_limit"] = {"wake_at": ev["data"]["wake_at"]}
			progress[run_id] = p
		_agent("albert").say(summary)


## The producer that owns the task an event names, or "" when no producer has claimed it.
func _owner_for(ev: Dictionary) -> String:
	var raw: Variant = ev.get("task_id")
	if raw == null or String(raw) == "":
		raw = ev.get("target", "")
	var task := String(raw) if raw != null else ""
	return String(task_owner.get(task, ""))


## Critics walk to the producer whose task they check; everyone else works at their own desk.
func _walk_target_for(actor: String, ev: Dictionary) -> Variant:
	if not CRITICS.has(actor):
		return null
	var owner_name := _owner_for(ev)
	if owner_name != "":
		var owner: AgentBot = _agent(owner_name)
		if owner != null and owner.agent_name != actor:
			# Each critic has its own spot beside the desk, so two reviewers of one task are both seen.
			return owner.home + Vector2(CRITICS.find(actor) * 22.0 - 60.0, 0.0)
	return null


func _packet(from: Vector2, to: Vector2, col: Color) -> void:
	var p: Packet = PacketScript.new()
	add_child(p)
	p.launch(from, to, col)


func _you_say(text: String, col: Color) -> void:
	_you_text = text.substr(0, 90)
	_you_color = col
	_you_until = _t + 6.0


func _push_ticker(ev: Dictionary) -> void:
	var s := String(ev.get("summary", ""))
	if s == "":
		return
	var actor := String(ev.get("actor", ""))
	ticker.push_front("%s  %s" % [actor if actor != "" else "albert", s])
	if ticker.size() > 6:
		ticker.resize(6)


# ---------------------------------------------------------------- input

func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventMouseButton and event.pressed and event.button_index == MOUSE_BUTTON_LEFT:
		var best: AgentBot = null
		var best_d := 60.0
		for a in agents.values():
			var d := (a as AgentBot).position.distance_to(get_global_mouse_position())
			if d < best_d:
				best_d = d
				best = a
		hud.set("selected", best)
	elif event is InputEventKey and event.pressed and event.keycode == KEY_TAB and runs.size() > 0:
		var ids: Array = runs.map(func(x: Variant) -> String: return String(x.get("id", "")) if x is Dictionary else "")
		var i := ids.find(focus_run)
		focus_run = String(ids[(i + 1) % ids.size()])
		_restore_run(focus_run)


# ---------------------------------------------------------------- floor

func _draw() -> void:
	var font := ThemeDB.fallback_font
	var vp := get_viewport_rect().size
	var grid := Color(0.13, 0.83, 0.93, 0.04)
	for x in range(0, int(vp.x) + 40, 40):
		draw_line(Vector2(x, 0), Vector2(x, vp.y), grid, 1.0)
	for y in range(0, int(vp.y) + 40, 40):
		draw_line(Vector2(0, y), Vector2(vp.x, y), grid, 1.0)
	_zone(font, Rect2(250, 140, 160, 190), "PLANNING", CLASS_COLORS["planner"])
	_zone(font, Rect2(430, 140, 820, 190), "PRODUCERS", CLASS_COLORS["producer"])
	_zone(font, Rect2(1215, 110, 330, 545), "CRITICS", CLASS_COLORS["critic"])
	_zone(font, Rect2(600, 660, 600, 150), "MAINTENANCE", CLASS_COLORS["maintainer"])
	if _guest_slots > 0:
		_zone(font, Rect2(110, 380, 330, 120 + (_guest_slots - 1) / 2 * 110), "GUESTS", CLASS_COLORS["guest"])
	_draw_you(font)
	# links from the core to every busy agent
	for a in agents.values():
		var bot := a as AgentBot
		if bot.agent_name != "albert" and bot.is_busy():
			var k := 0.5 + 0.5 * sin(_t * 4.0)
			draw_dashed_line(CORE, bot.position, Color(1.0, 0.69, 0.0, 0.18 + 0.12 * k), 1.5, 8.0)


func _draw_you(font: Font) -> void:
	var col := Color(0.13, 0.83, 0.93)
	var r := Rect2(YOU + Vector2(-60, -28), Vector2(120, 56))
	draw_rect(r, Color(col, 0.05))
	draw_rect(r, Color(col, 0.5), false, 1.5)
	draw_string(font, r.position + Vector2(10, 22), "YOU", HORIZONTAL_ALIGNMENT_LEFT, -1, 15, col)
	draw_string(font, r.position + Vector2(10, 42), "chat + PRs", HORIZONTAL_ALIGNMENT_LEFT, -1, 10, Color(col, 0.6))
	if _you_text != "" and _t < _you_until:
		var a := clampf((_you_until - _t) / 0.6, 0.0, 1.0)
		var w := minf(font.get_string_size(_you_text, HORIZONTAL_ALIGNMENT_LEFT, -1, 12).x + 20, 300.0)
		var b := Rect2(YOU + Vector2(-60, -82), Vector2(w, 40))
		draw_rect(b, Color(0.02, 0.05, 0.08, 0.92 * a))
		draw_rect(b, Color(_you_color, 0.8 * a), false, 1.5)
		draw_string(font, b.position + Vector2(10, 25), _you_text, HORIZONTAL_ALIGNMENT_LEFT, w - 20, 12, Color(1, 1, 1, a))


func _zone(font: Font, r: Rect2, label: String, col: Color) -> void:
	draw_rect(r, Color(col, 0.025))
	draw_rect(r, Color(col, 0.22), false, 1.0)
	draw_string(font, r.position + Vector2(10, 18), label, HORIZONTAL_ALIGNMENT_LEFT, -1, 11, Color(col, 0.7))
