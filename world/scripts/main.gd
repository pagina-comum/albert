extends Node2D
## Albert World: the office. Lays out one desk per agent by class (planner, producers, critics,
## maintainers, guests), with A.L.B.E.R.T. as the core in the middle, then animates the run
## store's live events:
##   span start   -> a gold packet flies from the parent (or the core) to the agent; it works
##   span end     -> a packet flies back colored by result; the agent stamps PASS or FAIL
##   critic spans -> the critic walks to the desk of the agent who produced that task
##   thought      -> a speech bubble with the agent's one-line narration
##   run.sleeping -> lights dim, ZZZ, and a countdown to the usage-limit reset
## Tab cycles which run the HUD follows; click an agent to see what it is doing and to change
## its look; T switches between the dark and the light theme (the console's toggle does too).
## The floor is the followed run's project background, else its customer's.

const AgentBotScript := preload("res://scripts/agent.gd")
const PacketScript := preload("res://scripts/packet.gd")
const HudScript := preload("res://scripts/hud.gd")
const FloorScript := preload("res://scripts/floor.gd")
const OverviewScript := preload("res://scripts/overview.gd")
const DeskScript := preload("res://scripts/teamdesk.gd")

const CORE := Vector2(1010, 455)
const CLASS_COLORS := {
	"orchestrator": Color(0.13, 0.83, 0.93),
	"planner": Color(0.13, 0.83, 0.93),
	"producer": Color(0.96, 0.70, 0.0),
	"critic": Color(0.69, 0.48, 1.0),
	"maintainer": Color(0.18, 0.84, 0.48),
	"guest": Color(0.36, 0.48, 0.54),
}
const PRODUCERS := ["loop-worker", "loop-designer", "loop-data-scientist", "loop-researcher", "loop-devops", "loop-documenter", "refactor-worker"]
const CRITICS := ["loop-verifier-dev", "loop-qa", "loop-skeptic-research", "code-reviewer", "security-reviewer", "performance-reviewer"]
const MAINTAINERS := ["loop-cleanup", "loop-scribe", "doc-writer", "codebase-locator"]
## The product team plans in the chat; their desks sit by YOU because they talk to you.
const PRODUCT := ["loop-product-owner", "loop-project-manager"]
const STRUCTURAL := ["wake", "chunk.run"]
## Your seat: chat messages travel from here to the core, replies and PRs come back here.
## Where your messages leave from: the team chat panel (bottom right) in a team's room.
const YOU := Vector2(1196, 742)
const TERMINAL := ["done", "converged", "stopped", "failed", "budget_exhausted", "stuck"]

var api: AlbertApi
var hud: Node2D
var desk: Node2D # the team room's board and chat (teamdesk.gd), on the HUD layer
var floor_node: Node2D
var looks: Dictionary = {} # agent name -> look dict from /api/looks
var looks_catalog: Dictionary = {}
var looks_writable: bool = false
var _theme_poll: float = 0.0
var agents: Dictionary = {} # name -> AgentBot
var task_owner: Dictionary = {} # task id -> producer agent name
var span_actor: Dictionary = {} # span id -> actor (to route the return packet)
var span_checks: Dictionary = {} # critic span id -> producer whose work it judges
var runs: Array = []
var focus_run: String = ""
var progress: Dictionary = {} # run id -> progress dict
var board_counts: Dictionary = {}
var _board_seen: Dictionary = {} # "customer/project" -> newest history ts already shown
## Planning older than the world itself is history, not news: never replay it on open.
var _board_since: String = Time.get_datetime_string_from_system(true)
var dispatcher: Dictionary = {}
var ticker: Array = []
var _guest_slots: int = 0
var _t: float = 0.0
var _you_text: String = ""
var _you_until: float = 0.0
var _you_color: Color = Color(0.13, 0.83, 0.93)
## "overview": every project's room from above. "team": one room up close (the run view).
var mode: String = "team"
var overview: Node2D = null
var team_customer: String = ""
var team_project: String = ""
var team_room: Dictionary = {} # the office's entry for the open team
var _team_names: Dictionary = {} # agent name -> true, for the open team


func _ready() -> void:
	floor_node = FloorScript.new()
	add_child(floor_node)
	_init_theme()
	api = AlbertApi.new()
	add_child(api)
	api.event_received.connect(_on_event)
	api.connection_changed.connect(func(ok: bool) -> void: hud.set("connected", ok))
	var layer := CanvasLayer.new()
	add_child(layer)
	hud = HudScript.new()
	layer.add_child(hud)
	hud.set("world", self)
	desk = DeskScript.new()
	desk.set("world", self)
	desk.visible = false
	layer.add_child(desk)
	desk.connect("sent", _on_desk_sent)
	if OS.get_cmdline_user_args().has("--gallery"):
		_gallery()
	elif OS.get_cmdline_user_args().has("--showcase"):
		_showcase()
	elif OS.get_cmdline_user_args().has("--court"):
		_court()
	elif OS.get_cmdline_user_args().has("--moods") or _url_param("moods") != "":
		_moods_mode = true # before the await: live events must not spawn agents meanwhile
		await _load_looks()
		_moods()
	else:
		_spawn("albert", "orchestrator", "session")
		overview = OverviewScript.new()
		overview.z_index = 5 # over the team view's agents and packets
		overview.set("world", self)
		overview.visible = false
		add_child(overview)
		overview.connect("team_selected", open_team)
		# Start on the bird's-eye view: in a browser the snapshot can take seconds, and the
		# office must not show an empty team room meanwhile.
		mode = "overview"
		overview.visible = true
		floor_node.visible = false
		await _sync_brand()
		await _load_looks()
		await _load_snapshot()
		await _start_mode()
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


## Where the office opens: a team named on the command line or in the URL (?customer=&project=),
## the team running a named run (--run= / ?run=), else the bird's-eye view of every team.
func _start_mode() -> void:
	var cust := ""
	var proj := ""
	var named_run := ""
	var card := ""
	for arg in OS.get_cmdline_user_args():
		if arg.begins_with("--card="):
			card = arg.substr(7)
		elif arg.begins_with("--customer="):
			cust = arg.substr(11)
		elif arg.begins_with("--project="):
			proj = arg.substr(10)
		elif arg.begins_with("--run="):
			named_run = arg.substr(6)
		elif arg == "--office":
			named_run = ""
	if cust == "":
		cust = _url_param("customer")
		proj = _url_param("project")
	if named_run == "":
		named_run = _url_param("run")
	if card == "":
		card = _url_param("card")
	await overview.call("refresh")
	if cust != "" and proj != "":
		# a link to one card (Home, an email): open the room on it, ready to answer it
		desk.set("pending_card", card)
		await open_team(cust, proj)
		return
	if named_run != "":
		for c in overview.get("data").get("customers", []):
			for p in (c as Dictionary).get("projects", []):
				for rr in (p as Dictionary).get("runs", []):
					if String((rr as Dictionary).get("run_id", "")) == named_run:
						await open_team(String((c as Dictionary).get("id")), String((p as Dictionary).get("id")), named_run)
						return
		# a run outside any project: the plain run view, no team filter
		mode = "team"
		return
	show_overview()


func show_overview() -> void:
	mode = "overview"
	if desk != null:
		desk.call("close")
	hud.set("selected", null)
	overview.visible = true
	floor_node.visible = false
	overview.call("refresh")


## Walk into one room: its team, its floor, and its live run if it has one.
func open_team(cust: String, proj: String, run_id: String = "") -> void:
	team_customer = cust
	team_project = proj
	team_room = overview.call("room", cust, proj)
	_team_names.clear()
	for m in team_room.get("team", []):
		_team_names[String((m as Dictionary).get("agent", ""))] = true
		_spawn(String((m as Dictionary).get("agent", "")), "guest", "")
	mode = "team"
	overview.visible = false
	floor_node.visible = true
	hud.set("selected", null)
	_pack_team()
	desk.call("open", cust, proj)
	if run_id == "":
		var team_runs: Array = team_room.get("runs", [])
		for rr in team_runs:
			if String((rr as Dictionary).get("status", "")) == "running":
				run_id = String((rr as Dictionary).get("run_id", ""))
				break
		if run_id == "" and team_runs.size() > 0:
			run_id = String((team_runs[0] as Dictionary).get("run_id", ""))
	focus_run = run_id
	for a in agents.values():
		(a as AgentBot).clear_spans()
		(a as AgentBot).hush()
	if focus_run != "":
		await _restore_run(focus_run)
	else:
		_apply_floor()


## A message from the team chat flies to whoever it is for: the agent, else the core.
func _on_desk_sent(target_agent: String) -> void:
	var to := CORE
	if target_agent != "" and agents.has(target_agent) and (agents[target_agent] as AgentBot).visible:
		to = (agents[target_agent] as AgentBot).position
	_packet(YOU, to, Color(0.13, 0.83, 0.93))


## In a team's room the desks close ranks: members sit side by side in their zone in the
## order the office lists them, so a team of three is not scattered over six desks.
func _pack_team() -> void:
	var prod := 0
	var crit := 0
	var prodteam := 0
	for m in team_room.get("team", []):
		var n := String((m as Dictionary).get("agent", ""))
		if not agents.has(n):
			continue
		var bot := agents[n] as AgentBot
		var at := bot.home
		if PRODUCERS.has(n) and prod < 6:
			at = Vector2(525 + prod * 120, 220)
			prod += 1
		elif CRITICS.has(n) and crit < 4:
			at = Vector2(1310 + (crit % 2) * 170, 220 + (crit / 2) * 175)
			crit += 1
		elif (PRODUCT.has(n) or n == "loop-planner") and prodteam < 3:
			at = Vector2(530 + prodteam * 120, 462)
			prodteam += 1
		if at != bot.home:
			bot.home = at
			if not bot.is_busy():
				bot.position = at
				bot.rest_at(null)


func _team_run_ids() -> Array:
	return (team_room.get("runs", []) as Array).map(func(x: Variant) -> String: return String((x as Dictionary).get("run_id", "")) if x is Dictionary else "")


func class_color(cls: String) -> Color:
	return CLASS_COLORS.get(cls, CLASS_COLORS["guest"])


func _process(delta: float) -> void:
	_t += delta
	if overview != null:
		# the open team keeps its office entry fresh (new runs, moods) while it is on screen
		if mode == "team" and team_customer != "":
			var fresh: Dictionary = overview.call("room", team_customer, team_project)
			if not fresh.is_empty():
				team_room = fresh
				var before := _team_names.size()
				for m in team_room.get("team", []):
					_team_names[String((m as Dictionary).get("agent", ""))] = true
				if _team_names.size() != before:
					_pack_team()
		for a in agents.values():
			var bot := a as AgentBot
			bot.visible = mode == "team" and (team_customer == "" or bot.agent_name == "albert" or _team_names.has(bot.agent_name) or bot.is_busy())
		# Between live events, a team member wears the mood the office gives it: happy after
		# a PASS, angry over a blocked card, waiting on you, asleep in a paused room. Live
		# spans win: an agent at work is never pinned.
		if mode == "team" and team_customer != "":
			for m in team_room.get("team", []):
				var md := m as Dictionary
				var bot: AgentBot = agents.get(String(md.get("agent", "")))
				if bot == null:
					continue
				var st := String(md.get("state", ""))
				bot.pinned_mood = st if not bot.is_busy() and st in ["happy", "angry", "waiting", "sleeping"] else ""
		if _library_glow > 0.0:
			_library_glow = maxf(0.0, _library_glow - delta)
		_lounge_poll -= delta
		if _lounge_poll <= 0.0:
			_lounge_poll = 0.5
			_assign_lounge()
	_mood_poll -= delta
	if _mood_poll <= 0.0:
		_mood_poll = 0.5
		_follow_run_mood()
	_theme_poll -= delta
	if _theme_poll <= 0.0:
		_theme_poll = 1.0
		_follow_console_theme()
	_layout_bubbles(delta)
	queue_redraw()


# Panels the bubbles must stay off: top HUD, board strip, ticker; in a team's room, the
# wall board and the team chat instead of the ticker.
const BUBBLE_KEEP_OUT := [Rect2(0, 0, 410, 112), Rect2(1030, 0, 410, 84), Rect2(0, 770, 530, 130)]
const BUBBLE_KEEP_OUT_TEAM := [Rect2(0, 0, 450, 120), Rect2(1150, 0, 450, 92), Rect2(10, 122, 432, 486), Rect2(1174, 590, 416, 304)]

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
				for o in (BUBBLE_KEEP_OUT_TEAM if desk != null and desk.visible else BUBBLE_KEEP_OUT):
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


# ---------------------------------------------------------------- gallery

const GALLERY_BODIES := ["classic", "round", "boxy", "slim", "drone", "cat", "owl", "ghost"]
const GALLERY_MONSTERS := ["blob", "furball", "horned", "slime", "octo", "yeti", "dino", "mushroom", "queen"]
const GALLERY_EYES := ["dots", "visor", "wide", "sleepy", "happy", "mono", "big", "cyclops", "googly"]
const GALLERY_WEARS := ["none", "headset", "cap", "glasses", "beret", "hardhat", "bowtie", "crown"]
const GALLERY_WEARS2 := ["monocle", "scarf", "horns", "bow", "flower", "partyhat", "goggles"]
const GALLERY_COLORS := ["amber", "cyan", "violet", "green", "coral", "rose", "sky", "lime", "slate", "gold"]
const GALLERY_ROW_H := 132.0

## --gallery: every body, eye style, accessory and palette color on one floor, offline. Used
## to render the looks catalog for docs; also a quick way to see a new look while drawing it.
## The last row shows the same agents in the soft and flat styles side by side.
func _gallery() -> void:
	var rows := [
		["BODIES", GALLERY_BODIES],
		["MONSTERS", GALLERY_MONSTERS],
		["EYES", GALLERY_EYES],
		["WEARS", GALLERY_WEARS],
		["MORE WEARS", GALLERY_WEARS2],
		["SOFT  vs  FLAT", ["furball", "furball", "horned", "horned", "octo", "octo", "dino", "dino"]],
	]
	for row in rows.size():
		var items: Array = rows[row][1]
		for i in items.size():
			var look := {"body": "classic", "eyes": "big", "accessory": "none", "color": "cyan", "style": "soft"}
			var label := String(items[i])
			match row:
				0, 1:
					look["body"] = items[i]
					look["color"] = GALLERY_COLORS[(i + row * 3) % GALLERY_COLORS.size()]
					look["eyes"] = "big" if row == 1 else "dots"
				2:
					look["body"] = "round"
					look["eyes"] = items[i]
					look["color"] = "sky"
				3, 4:
					look["body"] = "round"
					look["accessory"] = items[i]
					look["color"] = "violet"
				5:
					look["body"] = items[i]
					look["color"] = GALLERY_COLORS[i / 2 * 2 % GALLERY_COLORS.size()]
					look["style"] = "soft" if i % 2 == 0 else "flat"
					look["accessory"] = ["partyhat", "goggles", "bow", "flower"][i / 2]
					label = "%s %s" % [items[i], look["style"]]
			var a: AgentBot = AgentBotScript.new()
			var pos := Vector2(150 + i * 160, 152 + row * GALLERY_ROW_H)
			a.setup("gallery-%d-%d" % [row, i], "guest", "", CLASS_COLORS["guest"], pos)
			a.display_name = label
			a.desk_size = Vector2(84, 22)
			a.awake = true
			a.scale = Vector2(1.1, 1.1)
			a.set_look(look)
			add_child(a)
			agents[a.agent_name] = a
	_gallery_rows = rows


var _mood_poll := 0.0
var _moods_mode := false

## The office follows the run it shows: everyone dozes while it waits out a usage limit, and
## anyone not working holds up a question mark while it is paused at a checkpoint for you.
func _follow_run_mood() -> void:
	if _moods_mode or focus_run == "":
		return
	var p: Dictionary = progress.get(focus_run, {})
	var st := String(p.get("status", ""))
	for a in agents.values():
		var bot := a as AgentBot
		if bot.agent_name == "albert":
			continue
		bot.asleep = st == "sleeping" and not bot.is_busy()
		bot.waiting = (st == "checkpoint" or st == "awaiting_deploy_approval") and not bot.is_busy()


## --moods (or ?moods=1 in a browser): one agent in every mood, side by side, for the docs.
## --moods-agent=<name> picks whose look to use (default loop-worker).
func _moods() -> void:
	_moods_mode = true
	var who := "loop-worker"
	for arg in OS.get_cmdline_user_args():
		if arg.begins_with("--moods-agent="):
			who = arg.substr(14)
	var look: Dictionary = looks.get(who, {"body": "furball", "eyes": "big", "accessory": "headset", "color": "amber", "style": "soft"})
	var list := ["idle", "working", "sleeping", "angry", "happy", "waiting"]
	var words := {"idle": "idle", "working": "working", "sleeping": "sleeping", "angry": "something broke", "happy": "passed", "waiting": "needs you"}
	for i in list.size():
		var a: AgentBot = AgentBotScript.new()
		var pos := Vector2(200 + (i % 3) * 520, 360 + (i / 3) * 380)
		a.setup("mood-%s" % list[i], "producer", "", CLASS_COLORS["producer"], pos)
		a.display_name = String(words[list[i]])
		a.desk_size = Vector2(110, 26)
		a.awake = true
		a.scale = Vector2(2.4, 2.4)
		a.set_look(look)
		a.pinned_mood = String(list[i])
		add_child(a)
		agents[a.agent_name] = a
	_gallery_rows = [["MOODS", []]]


## --showcase: the monster cast up close, some celebrating a PASS, some typing, one sulking
## after a FAIL. Renders the hero image for the docs.
func _showcase() -> void:
	var cast := [
		["furball", "big", "cap", "amber", "happy"], ["horned", "big", "headset", "rose", "busy"],
		["octo", "big", "goggles", "violet", "idle"], ["dino", "big", "partyhat", "green", "happy"],
		["slime", "googly", "glasses", "lime", "busy"], ["blob", "cyclops", "beret", "cyan", "idle"],
		["yeti", "big", "hardhat", "sky", "sad"], ["mushroom", "happy", "none", "coral", "idle"],
	]
	for i in cast.size():
		var c: Array = cast[i]
		var a: AgentBot = AgentBotScript.new()
		var pos := Vector2(200 + (i % 4) * 400, 330 + (i / 4) * 390)
		a.setup("showcase-%d" % i, "guest", "", CLASS_COLORS["guest"], pos)
		a.display_name = String(c[0])
		a.desk_size = Vector2(84, 22)
		a.awake = true
		a.scale = Vector2(2.6, 2.6)
		a.set_look({"body": c[0], "eyes": c[1], "accessory": c[2], "color": c[3], "style": "soft"})
		add_child(a)
		agents[a.agent_name] = a
		match String(c[4]):
			"happy":
				a.stamp("PASS", WorldPalette.green())
			"sad":
				a.stamp("FAIL", WorldPalette.red())
			"busy":
				a.begin_span("showcase-span-%d" % i, "writing tests", "")
	_gallery_rows = [["SHOWCASE", []]]


## --court: the queen of all the monsters (the orchestrator's look) with her crew around her.
func _court() -> void:
	_moods_mode = true # fixed scene: live runs would walk into it
	var queen: AgentBot = AgentBotScript.new()
	queen.setup("court-queen", "guest", "", CLASS_COLORS["guest"], Vector2(800, 620))
	queen.display_name = WorldBrand.name.to_lower()
	queen.show_desk = false
	queen.awake = true
	queen.scale = Vector2(4.2, 4.2)
	queen.pinned_mood = "happy"
	queen.set_look({"body": "queen", "eyes": "big", "accessory": "none", "color": "violet", "style": "soft"})
	add_child(queen)
	agents[queen.agent_name] = queen
	# her crew around her, each in a mood of its own
	var crew := [["furball", "cap", "amber", "happy"], ["horned", "headset", "rose", "working"], ["octo", "goggles", "sky", "idle"],
		["dino", "partyhat", "green", "happy"], ["slime", "glasses", "lime", "working"], ["blob", "beret", "cyan", "idle"],
		["yeti", "hardhat", "coral", "sleeping"], ["mushroom", "none", "coral", "waiting"]]
	var spots := [Vector2(170, 360), Vector2(420, 300), Vector2(200, 700), Vector2(450, 760),
		Vector2(1430, 360), Vector2(1180, 300), Vector2(1400, 700), Vector2(1150, 760)]
	for i in crew.size():
		var c: Array = crew[i]
		var a: AgentBot = AgentBotScript.new()
		a.setup("court-%d" % i, "guest", "", CLASS_COLORS["guest"], spots[i])
		a.display_name = String(c[0])
		a.show_desk = false
		a.awake = true
		a.scale = Vector2(2.2, 2.2)
		a.pinned_mood = String(c[3])
		a.set_look({"body": c[0], "eyes": "big", "accessory": c[1], "color": c[2], "style": "soft"})
		add_child(a)
		agents[a.agent_name] = a
	_gallery_rows = [["COURT", []]]


var _gallery_rows: Array = []


# ---------------------------------------------------------------- theme

## --theme=light on the desktop, ?theme=light in the browser; the console's iframe passes it.
func _init_theme() -> void:
	_init_brand()
	var want := ""
	for arg in OS.get_cmdline_user_args():
		if arg.begins_with("--theme="):
			want = arg.substr(8)
	if want == "":
		want = _url_param("theme")
	_set_theme(want == "light")


## --brand=Amalia on the desktop, ?brand= in the browser. Letters (accents included), digits
## and spaces survive; the name only reaches draw_string, never a path.
func _init_brand() -> void:
	var want := ""
	for arg in OS.get_cmdline_user_args():
		if arg.begins_with("--brand="):
			want = arg.substr(8)
	if want == "" and OS.has_feature("web"):
		var q: Variant = JavaScriptBridge.eval("(new URLSearchParams(window.location.search).get('brand') || '').replace(/[^\\p{L}\\p{N} ]/gu, '').slice(0, 24)", true)
		want = String(q) if q != null else ""
	WorldBrand.apply(want)
	_brand_given = want != ""


## Without --brand or ?brand the office asks the console for its name, so a desktop run or an
## old bookmark says the same name as the console (ALBERT_BRAND_NAME), not a built-in default.
var _brand_given := false
func _sync_brand() -> void:
	if _brand_given:
		return
	var cfg: Variant = await api.get_json("/api/config")
	if cfg is Dictionary and cfg.get("brand") is Dictionary:
		var n := String((cfg["brand"] as Dictionary).get("name", ""))
		if n != "":
			WorldBrand.apply(n)
			if agents.has("albert"):
				(agents["albert"] as AgentBot).display_name = WorldBrand.acronym


## Browser builds take ?run= and ?theme= from the page URL, mirroring --run= and --theme=.
## Only [a-z0-9-] survives, so a crafted link cannot reach an unexpected API path.
func _url_param(key: String) -> String:
	if not OS.has_feature("web"):
		return ""
	var q: Variant = JavaScriptBridge.eval("(new URLSearchParams(window.location.search).get('%s') || '').replace(/[^a-z0-9-]/gi, '')" % key, true)
	return String(q) if q != null else ""


## Inside the console the world follows the console's theme toggle live. Same origin, so the
## parent document is readable; standalone, there is no parent and nothing changes.
func _follow_console_theme() -> void:
	if not OS.has_feature("web"):
		return
	var t: Variant = JavaScriptBridge.eval("(function(){try{return window.parent!==window?(window.parent.document.documentElement.dataset.theme||''):''}catch(e){return ''}})()", true)
	var v := String(t) if t != null else ""
	if v != "" and (v == "light") != WorldPalette.light:
		_set_theme(v == "light")


func _set_theme(light: bool) -> void:
	WorldPalette.light = light
	if desk != null:
		desk.call("_restyle_input")
	RenderingServer.set_default_clear_color(WorldPalette.floor_color())
	for a in agents.values():
		(a as AgentBot).queue_redraw()
	if floor_node != null:
		floor_node.queue_redraw()


# ---------------------------------------------------------------- looks and floor

func _load_looks() -> void:
	var r: Variant = await api.get_json("/api/looks")
	if not (r is Dictionary):
		return
	looks = r.get("looks", {}) if r.get("looks") is Dictionary else {}
	looks_catalog = r.get("catalog", {}) if r.get("catalog") is Dictionary else {}
	looks_writable = bool(r.get("writable", false))
	for n in agents:
		if looks.has(n):
			(agents[n] as AgentBot).set_look(looks[n])
	if overview != null:
		for n in looks:
			overview.call("restyle", n, looks[n])


## Cycles one part of the selected agent's look and saves it; a read-only console keeps the
## change on screen only and says so.
func change_look(bot: AgentBot, part: String, step: int) -> String:
	var lists := {"body": "bodies", "eyes": "eyes", "accessory": "accessories", "color": "colors", "style": "styles"}
	var options: Array = looks_catalog.get(lists.get(part, ""), [])
	if options.is_empty():
		return "looks are unavailable on this console"
	var cur: Dictionary = bot.look()
	var i := options.find(String(cur.get(part, "")))
	var next := String(options[(i + step + options.size()) % options.size()])
	bot.set_look({part: next})
	return await _save_look(bot, {part: next})


func reset_look(bot: AgentBot) -> String:
	var res: Array = await api.post_json("/api/looks/" + bot.agent_name.uri_encode(), {"reset": true})
	if int(res[0]) == 200 and res[1] is Dictionary and res[1].get("look") is Dictionary:
		bot.set_look(res[1]["look"])
		looks[bot.agent_name] = res[1]["look"]
		return "reset to default"
	return _save_error(int(res[0]), res[1])


func _save_look(bot: AgentBot, patch: Dictionary) -> String:
	var res: Array = await api.post_json("/api/looks/" + bot.agent_name.uri_encode(), patch)
	if int(res[0]) == 200:
		looks[bot.agent_name] = bot.look()
		return "saved"
	return _save_error(int(res[0]), res[1])


func _save_error(code: int, body: Variant) -> String:
	if code == 403:
		return "preview only: console is read-only"
	if body is Dictionary and body.has("error"):
		return String(body["error"])
	return "not saved (console unreachable)"


func _focused_run() -> Dictionary:
	for r in runs:
		if r is Dictionary and String(r.get("id", "")) == focus_run:
			return r
	return {}


func _apply_floor() -> void:
	var r := _focused_run()
	# an open team's floor is its project's, run or no run
	var bg: Variant = team_room.get("background") if mode == "team" and not team_room.is_empty() else r.get("background")
	var img := String(floor_node.call("apply", bg))
	if img != "":
		var bytes: Variant = await api.get_bytes("/api/backgrounds/" + img.uri_encode())
		if bytes is PackedByteArray:
			var image := Image.new()
			var lower := img.to_lower()
			var err := ERR_FILE_UNRECOGNIZED
			if lower.ends_with(".png"):
				err = image.load_png_from_buffer(bytes)
			elif lower.ends_with(".jpg") or lower.ends_with(".jpeg"):
				err = image.load_jpg_from_buffer(bytes)
			elif lower.ends_with(".webp"):
				err = image.load_webp_from_buffer(bytes)
			if err == OK:
				floor_node.call("set_image", ImageTexture.create_from_image(image))


# ---------------------------------------------------------------- layout

func _home_for(agent_name: String, cls: String) -> Vector2:
	if agent_name == "albert":
		return CORE
	# The room: the board on the left wall, producers along the top, critics on the right,
	# the product team under the producers, the core beside them, the lounge bottom left,
	# guests and maintainers bottom middle, and the team chat bottom right.
	if agent_name == "loop-planner":
		return Vector2(530, 462)
	var i := PRODUCT.find(agent_name)
	if i >= 0:
		return Vector2(650 + i * 120, 462)
	i = PRODUCERS.find(agent_name)
	if i >= 0:
		return Vector2(525 + i * 120, 220)
	i = CRITICS.find(agent_name)
	if i >= 0 and i < 4:
		return Vector2(1310 + (i % 2) * 170, 220 + (i / 2) * 175)
	i = MAINTAINERS.find(agent_name)
	if i >= 0:
		return Vector2(668 + i * 125, 832)
	# Unknown agents (another team's reviewers, a fifth critic, a new role) get a guest desk
	# instead of vanishing.
	var slot := _guest_slots
	_guest_slots += 1
	return Vector2(668 + (slot % 4) * 125, 718 + (slot / 4) * 114)


func _class_of(agent_name: String, fallback: String) -> String:
	if agent_name == "albert":
		return "orchestrator"
	if agent_name == "loop-planner" or PRODUCT.has(agent_name):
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
	if looks.has(agent_name):
		a.set_look(looks[agent_name])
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
	if focus_run == "":
		focus_run = _url_param("run")
	if focus_run == "" or not runs.any(func(x: Variant) -> bool: return x is Dictionary and x.get("id") == focus_run):
		var active: Variant = r.get("active_run_id")
		focus_run = String(active) if active != null else (String(runs[0].get("id")) if runs.size() > 0 else "")
	if focus_run != "":
		await _restore_run(focus_run)


## Bring the office to the state the trace says it is in: open spans mean agents at work now.
func _restore_run(run_id: String) -> void:
	span_checks.clear()
	_apply_floor()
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
	if _moods_mode:
		return # the showcase shows fixed moods; live runs would walk into it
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
		"board":
			_load_workspace()
			if desk != null and desk.visible:
				desk.call("refresh")
			if data is Dictionary:
				_board_activity(String(data.get("customer", "")), String(data.get("project", "")))
		"workspace":
			# a background may have changed: refresh the runs (they carry it) and the floor
			_load_workspace()
			var r: Variant = await api.get_json("/api/runs")
			if r is Dictionary:
				runs = r.get("runs", [])
				_apply_floor()
		"looks":
			_load_looks()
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
	# The bird's-eye view reads its moods from /api/office; agents only act out a team they are in.
	if mode != "team":
		return
	# An open team only acts out its own project's runs; a new one of theirs becomes the focus.
	if mode == "team" and team_customer != "" and run_id != "":
		if not _team_run_ids().has(run_id):
			return
		if focus_run == "":
			focus_run = run_id
			await _restore_run(run_id)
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
	if type == "memory.proposed":
		# The curator read a finished card: a light bulb over the product owner, and a new book
		# glows on the library shelf until you keep or drop it.
		var thinker := "loop-product-owner" if agents.has("loop-product-owner") else "albert"
		_agent(thinker).idea()
		_agent(thinker).say(summary)
		_packet(_agent(thinker).home, LIBRARY.get_center(), Color(1.0, 0.86, 0.3))
		_library_glow = 3.0
		return
	if type == "memory.used":
		# The run takes its memory: a book flies from the library to the planner.
		_packet(LIBRARY.get_center(), _agent("loop-planner").home if agents.has("loop-planner") else CORE, Color(0.69, 0.48, 1.0))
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


## The product team works on boards, not in runs: show their planning as it lands. The
## Product Owner says what it added; the Project Manager says who got what and sends a packet
## to that agent's desk. Only changes made after the world opened are shown, so opening it
## never replays old history.
func _board_activity(cust: String, proj: String) -> void:
	if cust == "" or proj == "":
		return
	var b: Variant = await api.get_json("/api/customers/%s/projects/%s/board" % [cust.uri_encode(), proj.uri_encode()])
	if not (b is Dictionary) or not (b.get("board") is Dictionary):
		return
	var key := cust + "/" + proj
	var newest := String(_board_seen.get(key, _board_since))
	var fresh: Array = []
	var top := newest
	for c in b["board"].get("cards", []):
		if not (c is Dictionary):
			continue
		for h in c.get("history", []):
			if not (h is Dictionary):
				continue
			var ts := String(h.get("ts", ""))
			if ts > top:
				top = ts
			if ts > newest and PRODUCT.has("loop-" + String(h.get("by", ""))):
				fresh.append({"ts": ts, "h": h, "card": c})
	_board_seen[key] = top
	fresh.sort_custom(func(a: Dictionary, z: Dictionary) -> bool: return String(a["ts"]) < String(z["ts"]))
	var said := {} # bot -> [latest line, how many changes]
	for f in fresh:
		var h: Dictionary = f["h"]
		var c: Dictionary = f["card"]
		var who := _agent("loop-" + String(h.get("by", "")))
		var id := String(c.get("id", ""))
		var text := ""
		if h.get("from") == null:
			text = "%s added: %s" % [id, String(c.get("title", ""))]
		elif h.get("from") == h.get("to"):
			text = "%s: %s" % [id, String(h.get("note", ""))]
		else:
			text = "%s to %s" % [id, String(h.get("to", "")).to_upper().replace("_", " ")]
		said[who] = [text, int(said[who][1]) + 1 if said.has(who) else 1]
		var role := String(c.get("role", "")) if c.get("role") != null else ""
		if role != "" and (text.contains("assigned to") or String(h.get("to", "")) == "ready"):
			var target := _agent("loop-" + role)
			_packet(who.home, target.home, CLASS_COLORS["planner"])
	for w in said:
		var n := int(said[w][1])
		(w as AgentBot).say(String(said[w][0]) + ("  (+%d more)" % (n - 1) if n > 1 else ""))
		(w as AgentBot).stamp("PLAN", CLASS_COLORS["planner"])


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
	var who := actor if actor != "" and not ["albert", "controller", "chief"].has(actor) else WorldBrand.name.to_lower()
	ticker.push_front("%s  %s" % [who, s])
	if ticker.size() > 6:
		ticker.resize(6)


# ---------------------------------------------------------------- input

func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventMouseButton and event.pressed and (event.button_index == MOUSE_BUTTON_WHEEL_UP or event.button_index == MOUSE_BUTTON_WHEEL_DOWN):
		if mode == "team" and desk.call("handle_wheel", event.position, event.button_index == MOUSE_BUTTON_WHEEL_UP):
			return
	if event is InputEventMouseButton and event.pressed and event.button_index == MOUSE_BUTTON_LEFT:
		if hud.call("handle_click", event.position):
			return
		if mode == "team" and desk.call("handle_click", event.position):
			if desk.call("typing") and not (desk.get("input") as Control).get_global_rect().has_point(event.position):
				(desk.get("input") as Control).release_focus()
			return
		if desk.call("typing"):
			(desk.get("input") as Control).release_focus()
		if mode == "overview":
			overview.call("click", get_global_mouse_position())
			return
		var best: AgentBot = null
		var best_d := 60.0
		for a in agents.values():
			var d := (a as AgentBot).position.distance_to(get_global_mouse_position())
			if d < best_d:
				best_d = d
				best = a
		hud.set("selected", best)
	elif event is InputEventKey and event.pressed and desk != null and desk.call("typing"):
		# the chat box has the keyboard: ESC leaves the box, nothing else reaches the office
		if event.keycode == KEY_ESCAPE:
			(desk.get("input") as Control).release_focus()
		return
	elif event is InputEventKey and event.pressed and event.keycode == KEY_ESCAPE and mode == "team" and not (desk.get("selected") as Dictionary).is_empty():
		desk.set("selected", {})
	elif event is InputEventKey and event.pressed and (event.keycode == KEY_ESCAPE or event.keycode == KEY_BACKSPACE) and mode == "team" and overview != null:
		show_overview()
	elif event is InputEventKey and event.pressed and event.keycode == KEY_ENTER and mode == "team" and desk.visible:
		(desk.get("input") as Control).grab_focus()
	elif event is InputEventKey and event.pressed and event.keycode == KEY_T:
		_set_theme(not WorldPalette.light)
	elif event is InputEventKey and event.pressed and event.keycode == KEY_TAB and runs.size() > 0 and mode == "team":
		var ids: Array = runs.map(func(x: Variant) -> String: return String(x.get("id", "")) if x is Dictionary else "")
		var i := ids.find(focus_run)
		focus_run = String(ids[(i + 1) % ids.size()])
		_restore_run(focus_run)


# ---------------------------------------------------------------- floor

func _draw() -> void:
	var font := ThemeDB.fallback_font
	if not _gallery_rows.is_empty() and String(_gallery_rows[0][0]) == "SHOWCASE":
		draw_string(font, Vector2(60, 56), WorldBrand.title("THE MONSTER CREW"), HORIZONTAL_ALIGNMENT_LEFT, -1, 22, WorldPalette.accent())
		return
	if not _gallery_rows.is_empty() and String(_gallery_rows[0][0]) == "COURT":
		draw_string(font, Vector2(60, 56), WorldBrand.title("THE QUEEN OF ALL THE MONSTERS"), HORIZONTAL_ALIGNMENT_LEFT, -1, 22, WorldPalette.accent())
		return
	if not _gallery_rows.is_empty() and String(_gallery_rows[0][0]) == "MOODS":
		draw_string(font, Vector2(60, 56), WorldBrand.title("MOODS"), HORIZONTAL_ALIGNMENT_LEFT, -1, 22, WorldPalette.accent())
		draw_string(font, Vector2(60, 84), "Working at the laptop, asleep through a usage limit, fuming when something breaks, hopping on a PASS, waiting when a card needs you.", HORIZONTAL_ALIGNMENT_LEFT, -1, 13, WorldPalette.dim())
		return
	if not _gallery_rows.is_empty():
		for row in _gallery_rows.size():
			_zone(font, Rect2(60, 88 + row * GALLERY_ROW_H, 1480, GALLERY_ROW_H - 10), String(_gallery_rows[row][0]), WorldPalette.accent())
		draw_string(font, Vector2(60, 50), WorldBrand.title("LOOKS"), HORIZONTAL_ALIGNMENT_LEFT, -1, 20, WorldPalette.accent())
		draw_string(font, Vector2(60, 74), "Every agent is a body, eyes, something to wear, a color and a style. Click an agent in the world to restyle it.", HORIZONTAL_ALIGNMENT_LEFT, -1, 12, WorldPalette.dim())
		return
	if mode == "overview":
		return # the overview draws every room itself
	var in_team := desk != null and desk.visible
	_draw_wall(font)
	_draw_light_pools()
	if not in_team:
		_draw_whiteboard(font) # the team desk draws the real board in a team's room
	_draw_lounge(font)
	if _shown("loop-planner") or _shown("loop-product-owner") or _shown("loop-project-manager"):
		_zone(font, Rect2(456, 372, 384, 180), "PRODUCT TEAM", CLASS_COLORS["planner"])
	_zone(font, Rect2(456, 140, 744, 190), "PRODUCERS", CLASS_COLORS["producer"])
	_zone(font, Rect2(1215, 110, 370, 370), "CRITICS", CLASS_COLORS["critic"])
	var guests := false
	var maint := MAINTAINERS.any(_shown)
	for a in agents.values():
		var bot := a as AgentBot
		if bot.visible and bot.home.y > 690 and bot.home.y < 760 and bot.home.x > 600:
			guests = true
	if guests or maint:
		var top := 640.0 if guests else 756.0
		_zone(font, Rect2(596, top, 560, 884 - top), "GUESTS" if guests and not maint else ("MAINTENANCE" if not guests else "GUESTS AND MAINTENANCE"), CLASS_COLORS["maintainer"] if maint else CLASS_COLORS["guest"])
	if not in_team:
		_draw_you(font)
	# links from the core to every busy agent
	for a in agents.values():
		var bot := a as AgentBot
		if bot.agent_name != "albert" and bot.is_busy():
			var k := 0.5 + 0.5 * sin(_t * 4.0)
			draw_dashed_line(CORE, bot.position, Color(WorldPalette.gold(), 0.18 + 0.12 * k), 1.5, 8.0)


## Zones show only when someone sits in them: an open team's room has no empty corners.
func _shown(agent_name: String) -> bool:
	return agents.has(agent_name) and (agents[agent_name] as AgentBot).visible


func _draw_you(font: Font) -> void:
	var col := WorldPalette.accent()
	var r := Rect2(YOU + Vector2(-60, -28), Vector2(120, 56))
	draw_rect(r, Color(col, 0.05))
	draw_rect(r, Color(col, 0.5), false, 1.5)
	draw_string(font, r.position + Vector2(10, 22), "YOU", HORIZONTAL_ALIGNMENT_LEFT, -1, 15, col)
	draw_string(font, r.position + Vector2(10, 42), "chat + PRs", HORIZONTAL_ALIGNMENT_LEFT, -1, 10, Color(col, 0.6))
	if _you_text != "" and _t < _you_until:
		var a := clampf((_you_until - _t) / 0.6, 0.0, 1.0)
		var w := minf(font.get_string_size(_you_text, HORIZONTAL_ALIGNMENT_LEFT, -1, 12).x + 20, 300.0)
		var b := Rect2(YOU + Vector2(-60, -82), Vector2(w, 40))
		var fill := WorldPalette.bubble_fill()
		draw_rect(b, Color(fill, fill.a * a))
		draw_rect(b, Color(WorldPalette.ink(_you_color), 0.8 * a), false, 1.5)
		draw_string(font, b.position + Vector2(10, 25), _you_text, HORIZONTAL_ALIGNMENT_LEFT, w - 20, 12, Color(WorldPalette.text(), a))


## A zone is a rug under its desks with a name plaque, so the room reads as furnished, not
## as a chart. Frosted on the light theme so busy floors (garden, an image) stay calm.
func _zone(font: Font, r: Rect2, label: String, col: Color) -> void:
	var c := WorldPalette.ink(col)
	var L := WorldPalette.light
	var rug := _round_rect(r, 14.0)
	draw_colored_polygon(rug, Color(1, 1, 1, 0.6) if L else Color(c, 0.045))
	draw_polyline(_closed(rug), Color(c, 0.40 if L else 0.30), 1.5)
	draw_polyline(_closed(_round_rect(r.grow(-6), 10.0)), Color(c, 0.14 if L else 0.10), 1.0)
	var w := font.get_string_size(label, HORIZONTAL_ALIGNMENT_LEFT, -1, 10).x + 18
	var plaque := Rect2(r.position + Vector2(14, -9), Vector2(w, 18))
	draw_colored_polygon(_round_rect(plaque, 9.0), Color(c, 0.92))
	draw_string(font, plaque.position + Vector2(9, 13), label, HORIZONTAL_ALIGNMENT_LEFT, -1, 10, WorldPalette.floor_color())


func _round_rect(r: Rect2, radius: float) -> PackedVector2Array:
	var pts := PackedVector2Array()
	var rad := minf(radius, minf(r.size.x, r.size.y) / 2.0)
	var corners := [[r.position + Vector2(rad, rad), PI], [Vector2(r.end.x - rad, r.position.y + rad), -PI / 2.0], [r.end - Vector2(rad, rad), 0.0], [Vector2(r.position.x + rad, r.end.y - rad), PI / 2.0]]
	for cr in corners:
		for i in 7:
			var a: float = float(cr[1]) + float(i) / 6.0 * (PI / 2.0)
			pts.append((cr[0] as Vector2) + Vector2(cos(a), sin(a)) * rad)
	return pts


func _closed(pts: PackedVector2Array) -> PackedVector2Array:
	var out := pts.duplicate()
	out.append(pts[0])
	return out


# ---------------------------------------------------------------- the team room's furniture

## The top wall: plaster, a baseboard, and windows onto a day sky (light theme) or a night one
## (dark theme). The HUD panels sit over its ends.
func _draw_wall(_font: Font) -> void:
	var L := WorldPalette.light
	var vp := get_viewport_rect().size
	var wall := Color(0.87, 0.85, 0.81) if L else Color(0.055, 0.07, 0.09)
	draw_rect(Rect2(0, 0, vp.x, 96), wall)
	draw_rect(Rect2(0, 92, vp.x, 4), Color(0.70, 0.67, 0.62) if L else Color(0.11, 0.14, 0.17))
	for i in 5:
		var w := Rect2(474 + i * 134, 16, 112, 62)
		if L:
			draw_rect(w, Color(0.62, 0.80, 0.95))
			draw_rect(Rect2(w.position, Vector2(w.size.x, 24)), Color(0.50, 0.72, 0.93))
			# clouds drift past
			var cx := fmod(_t * 6.0 + i * 47.0, w.size.x + 60.0) - 30.0
			for k in 3:
				var cp := w.position + Vector2(cx + k * 11, 30 + (k % 2) * 4)
				if cp.x > w.position.x + 6 and cp.x < w.end.x - 6:
					draw_circle(cp, 7 - k, Color(1, 1, 1, 0.9))
			if i == 3:
				draw_circle(w.position + Vector2(84, 20), 9, Color(1.0, 0.88, 0.45))
		else:
			draw_rect(w, Color(0.03, 0.05, 0.12))
			for k in 6:
				var sp := w.position + Vector2(fmod(17.0 * (k + 1) + i * 29.0, w.size.x - 8) + 4, fmod(11.0 * (k + 2) + i * 13.0, w.size.y - 8) + 4)
				draw_circle(sp, 0.9 + 0.5 * sin(_t * 2.0 + k + i), Color(1, 1, 0.9, 0.7))
			if i == 3:
				draw_circle(w.position + Vector2(84, 20), 9, Color(0.95, 0.93, 0.8))
				draw_circle(w.position + Vector2(89, 17), 8, Color(0.03, 0.05, 0.12))
		var frame := Color(0.98, 0.98, 0.97) if L else Color(0.16, 0.2, 0.24)
		draw_rect(w, frame, false, 4.0)
		draw_line(Vector2(w.get_center().x, w.position.y), Vector2(w.get_center().x, w.end.y), frame, 3.0)
		draw_line(Vector2(w.position.x, w.get_center().y), Vector2(w.end.x, w.get_center().y), frame, 2.0)
		draw_rect(Rect2(w.position.x - 6, w.end.y + 2, w.size.x + 12, 5), Color(0.78, 0.75, 0.7) if L else Color(0.12, 0.15, 0.18))
	_plant(Vector2(452, 128), 1.0)
	_plant(Vector2(1192, 128), 0.9)
	_plant(Vector2(1180, 852), 1.1)


func _plant(at: Vector2, k: float) -> void:
	var L := WorldPalette.light
	var leaf := Color(0.26, 0.62, 0.36) if L else Color(0.18, 0.5, 0.3)
	var sway := sin(_t * 1.1 + at.x) * 2.0
	for i in 7:
		var a := -PI / 2.0 + (float(i) - 3.0) * 0.42
		var tip := at + Vector2(cos(a), sin(a)) * 22.0 * k + Vector2(sway * (1.0 - absf(float(i) - 3.0) / 3.0), 0)
		draw_line(at, tip, leaf.darkened(0.15 * (i % 2)), 4.0 * k)
		draw_circle(tip, 4.2 * k, leaf.lightened(0.08 * (i % 3)))
	var pot := Rect2(at + Vector2(-11, -2) * k, Vector2(22, 18) * k)
	draw_colored_polygon(PackedVector2Array([pot.position, Vector2(pot.end.x, pot.position.y), Vector2(pot.end.x - 3 * k, pot.end.y), Vector2(pot.position.x + 3 * k, pot.end.y)]), Color(0.78, 0.45, 0.30) if L else Color(0.55, 0.30, 0.20))


## The team's board on the side wall: sticky notes with the titles of what is ready, in
## progress, waiting on you and done (from the office data; counts only outside a team).
func _draw_whiteboard(font: Font) -> void:
	var r := Rect2(24, 134, 208, 226)
	var L := WorldPalette.light
	draw_rect(Rect2(r.position + Vector2(3, 4), r.size), Color(0, 0, 0, 0.12 if L else 0.3))
	draw_rect(r, Color(0.99, 0.99, 0.98) if L else Color(0.84, 0.88, 0.9))
	draw_rect(r, Color(0.6, 0.64, 0.68), false, 3.0)
	var ink := Color(0.14, 0.18, 0.24)
	var title := "BOARD"
	if team_project != "":
		title = String(team_room.get("name", team_project)).to_upper()
	draw_string(font, r.position + Vector2(10, 18), title, HORIZONTAL_ALIGNMENT_LEFT, r.size.x - 20, 11, ink)
	var cols := [["ready", "READY", "sky"], ["in_progress", "DOING", "amber"], ["needs_you", "YOU", "coral"], ["done", "DONE", "green"]]
	var counts: Dictionary = team_room.get("counts", board_counts) if team_project != "" else board_counts
	var wall: Dictionary = team_room.get("wall", {}) if team_project != "" else {}
	var cw := (r.size.x - 12) / 2.0
	for i in cols.size():
		var k: String = cols[i][0]
		var cell := Rect2(r.position + Vector2(6 + (i % 2) * cw, 28 + (i / 2) * 98), Vector2(cw, 94))
		draw_string(font, cell.position + Vector2(4, 10), "%s  %d" % [cols[i][1], int(counts.get(k, 0))], HORIZONTAL_ALIGNMENT_LEFT, cw - 8, 9, Color(ink, 0.75))
		var notes: Array = wall.get(k, [])
		var col: Color = WorldPalette.NAMED[cols[i][2]]
		var shown := mini(notes.size(), 3) if not notes.is_empty() else mini(int(counts.get(k, 0)), 3)
		for j in shown:
			var nr := Rect2(cell.position + Vector2(3 + (j % 2) * 2, 15 + j * 26), Vector2(cw - 10, 23))
			draw_rect(Rect2(nr.position + Vector2(1, 2), nr.size), Color(0, 0, 0, 0.12))
			draw_rect(nr, col.lightened(0.35))
			draw_rect(Rect2(nr.position, Vector2(nr.size.x, 3)), col)
			if j < notes.size():
				var t := String((notes[j] as Dictionary).get("title", ""))
				draw_string(font, nr.position + Vector2(4, 15), t, HORIZONTAL_ALIGNMENT_LEFT, nr.size.x - 8, 8, ink)


## Ceiling lights: warm pools over the desks on the dark theme, soft daylight on the light one.
func _draw_light_pools() -> void:
	var L := WorldPalette.light
	var warm := Color(1.0, 0.86, 0.6) if not L else Color(1.0, 1.0, 0.96)
	# many faint discs read as one soft pool; a few strong ones read as rings
	for c in [Vector2(640, 240), Vector2(940, 240), Vector2(1400, 300), Vector2(650, 470), Vector2(880, 760)]:
		for k in 12:
			draw_circle(c, 160.0 - k * 12.0, Color(warm, 0.006 if not L else 0.012))


# ---------------------------------------------------------------- the lounge

const LOUNGE := Rect2(16, 614, 562, 274)
## Where people sit or stand in the lounge (their feet), and what the spot is.
const LOUNGE_SPOTS := [
	[Vector2(226, 822), "sofa"], [Vector2(292, 822), "sofa"], [Vector2(358, 822), "sofa"],
	[Vector2(478, 832), "armchair"], [Vector2(74, 858), "beanbag"],
	[Vector2(324, 712), "foosball"], [Vector2(500, 712), "foosball"],
	[Vector2(180, 712), "coffee"], [Vector2(122, 786), "books"],
]
## Sleepy agents find a seat; happy ones play; idle ones get a coffee or browse the shelf; a
## grumpy one with nothing left to fix cools off with a coffee or a book.
const LOUNGE_PREFS := {
	"sleeping": ["sofa", "beanbag", "armchair"],
	"happy": ["foosball", "coffee", "armchair", "sofa"],
	"idle": ["coffee", "books", "armchair", "sofa", "beanbag", "foosball"],
	"angry": ["coffee", "books", "armchair", "beanbag"],
}
var _lounge_poll := 0.0
var _foosball_players := 0


## Team members with no open cards left take a break in the lounge, and walk back to their desk
## the moment work starts. The console says who that is (each member's "lounge" flag, from its
## open todos); without it, anyone idle, happy or asleep goes, as before.
func _assign_lounge() -> void:
	var states := {}
	var lounge := {}
	if mode == "team" and team_customer != "":
		for m in team_room.get("team", []):
			var d := m as Dictionary
			var n0 := String(d.get("agent", ""))
			states[n0] = String(d.get("state", ""))
			if d.has("lounge"):
				lounge[n0] = bool(d.get("lounge"))
			var bot0: AgentBot = agents.get(n0)
			if bot0 != null:
				bot0.todos = int(d.get("todos", -1))
	var names: Array = agents.keys()
	names.sort()
	var taken := {}
	_foosball_players = 0
	for n in names:
		var bot := agents[n] as AgentBot
		if n == "albert":
			continue
		var st := String(states.get(n, ""))
		var spot: Variant = null
		var kind := ""
		var goes: bool = bool(lounge[n]) if lounge.has(n) else LOUNGE_PREFS.has(st) and st != "angry"
		if goes and bot.visible and not bot.is_busy() and hud.get("selected") != bot:
			for k in LOUNGE_PREFS.get(st, LOUNGE_PREFS["idle"]):
				for i in LOUNGE_SPOTS.size():
					if not taken.has(i) and String(LOUNGE_SPOTS[i][1]) == k:
						spot = LOUNGE_SPOTS[i][0]
						kind = k
						taken[i] = true
						if k == "foosball":
							_foosball_players += 1
						break
				if spot != null:
					break
		bot.rest_at(spot, kind)


# ---------------------------------------------------------------- the memory library

## The bookshelf in the lounge is the team's memory: one book per kept entry, coloured by kind,
## and glowing books on the top shelf for entries a finished card proposed and you have not
## kept or dropped yet. Outside a team (or before the console says) it is an ordinary shelf.
const LIBRARY := Rect2(24, 630, 70, 152)
const MEMORY_KIND_COLORS := {
	"architecture": Color("#22d3ee"), "convention": Color("#b17bff"), "decision": Color("#f5b301"),
	"pitfall": Color("#ff5d5d"), "command": Color("#2fd67b"), "glossary": Color("#9fb3bf"),
}
var _library_glow := 0.0


func _draw_library(font: Font) -> void:
	var L := WorldPalette.light
	var shelf := LIBRARY
	draw_rect(shelf, Color(0.45, 0.31, 0.2) if L else Color(0.3, 0.2, 0.13))
	var mem: Dictionary = team_room.get("memory", {}) if team_project != "" else {}
	var books: Array = []
	var proposed := int(mem.get("proposed", 0))
	if mem.is_empty():
		# decoration: a full shelf of anonymous books
		var deco := [Color("#1f4fc9"), Color("#e0b84a"), Color("#ff7a59"), Color("#2ed67a"), Color("#b07aff"), Color("#f6f1e6"), Color("#4c9dff")]
		for i in 40:
			books.append(deco[i % deco.size()])
	else:
		var by_kind: Dictionary = mem.get("by_kind", {})
		for k in MEMORY_KIND_COLORS.keys():
			for i in int(by_kind.get(k, 0)):
				books.append(MEMORY_KIND_COLORS[k])
	# proposals first on the top shelf, glowing; then the kept books fill the shelves
	var slots: Array = []
	for i in mini(proposed, 6):
		slots.append({"col": Color(1.0, 0.86, 0.3), "glow": true})
	for c in books:
		slots.append({"col": c, "glow": false})
	var n := 0
	for sh in 4:
		var sy := shelf.position.y + 8 + sh * 36
		draw_rect(Rect2(shelf.position.x + 4, sy + 28, shelf.size.x - 8, 4), Color(0.25, 0.17, 0.11))
		var bx := shelf.position.x + 6
		var k := 0
		while bx < shelf.end.x - 10 and n < slots.size():
			var slot: Dictionary = slots[n]
			var w := 5.0 + float((sh * 7 + k * 3) % 4)
			var h := 18.0 + float((sh * 5 + k * 11) % 9)
			var br := Rect2(bx, sy + 28 - h, w, h)
			var col: Color = slot["col"]
			if bool(slot["glow"]):
				var pulse := 0.5 + 0.5 * sin(_t * 3.0 + float(n))
				draw_rect(br.grow(2.0 + 1.5 * pulse), Color(1.0, 0.86, 0.3, 0.25 + 0.2 * pulse))
				draw_rect(br, col)
			else:
				draw_rect(br, col.darkened(0.1 if L else 0.3))
			bx += w + 1.5
			k += 1
			n += 1
	if _library_glow > 0.0:
		draw_rect(shelf.grow(4.0), Color(1.0, 0.86, 0.3, 0.35 * minf(_library_glow, 1.0)), false, 3.0)
	if not mem.is_empty():
		var label := "MEMORY %d" % int(mem.get("active", 0))
		if proposed > 0:
			label += "  +%d" % proposed
		# under the shelf: the plant on top of it would hide a plaque placed above
		var plaque := Rect2(Vector2(shelf.position.x - 4, shelf.end.y + 4), Vector2(shelf.size.x + 8, 14))
		draw_rect(plaque, Color(0.12, 0.1, 0.08, 0.85) if not L else Color(0.33, 0.22, 0.14, 0.95))
		var ink := Color(1.0, 0.86, 0.3) if proposed > 0 else Color(0.85, 0.82, 0.76)
		draw_string(font, plaque.position + Vector2(4, 11), label, HORIZONTAL_ALIGNMENT_LEFT, plaque.size.x - 6, 9, ink)


## The lounge: parquet, an azulejo rug, a sofa, an armchair and a beanbag, a coffee bar, a
## bookshelf, a foosball table and a floor lamp. Agents on a break come here.
func _draw_lounge(font: Font) -> void:
	var L := WorldPalette.light
	var r := LOUNGE
	# parquet floor
	var wood := Color(0.84, 0.70, 0.52) if L else Color(0.19, 0.14, 0.10)
	draw_colored_polygon(_round_rect(r, 16), wood)
	var y := r.position.y + 14.0
	var row := 0
	while y < r.end.y - 4:
		draw_line(Vector2(r.position.x + 6, y), Vector2(r.end.x - 6, y), wood.darkened(0.12), 1.0)
		var x := r.position.x + (40.0 if row % 2 == 0 else 10.0)
		while x < r.end.x - 10:
			draw_line(Vector2(x, y - 14), Vector2(x, y), wood.darkened(0.1), 1.0)
			x += 70.0
		y += 14.0
		row += 1
	# glass partition along the top and the right, with posts
	var glass := Color(0.55, 0.8, 0.9, 0.55) if L else Color(0.35, 0.65, 0.75, 0.35)
	draw_line(Vector2(r.position.x + 8, r.position.y), Vector2(r.end.x - 8, r.position.y), glass, 4.0)
	draw_line(Vector2(r.end.x, r.position.y + 8), Vector2(r.end.x, r.end.y - 70), glass, 4.0)
	for px in [r.position.x + 120, r.position.x + 280, r.position.x + 440]:
		draw_rect(Rect2(px - 2, r.position.y - 4, 4, 8), glass.darkened(0.3))
	# the azulejo rug under the sofa corner
	_azulejo_rug(Rect2(174, 734, 250, 132))
	# coffee bar with an espresso machine
	var bar := Rect2(112, 632, 136, 40)
	draw_colored_polygon(_round_rect(bar, 6), Color(0.36, 0.25, 0.18) if not L else Color(0.55, 0.38, 0.26))
	draw_rect(Rect2(bar.position + Vector2(0, -6), Vector2(bar.size.x, 8)), Color(0.85, 0.85, 0.82) if L else Color(0.55, 0.57, 0.58))
	var mach := Rect2(bar.position + Vector2(14, -38), Vector2(46, 36))
	draw_colored_polygon(_round_rect(mach, 5), Color(0.7, 0.72, 0.74) if L else Color(0.42, 0.45, 0.48))
	draw_rect(Rect2(mach.position + Vector2(8, 8), Vector2(30, 6)), Color(0.15, 0.17, 0.2))
	draw_circle(mach.position + Vector2(38, 24), 3, WorldPalette.green() if fmod(_t, 1.6) < 1.1 else Color(0.2, 0.3, 0.25))
	draw_circle(mach.position + Vector2(20, 30), 4, Color(0.97, 0.97, 0.95))
	for i in 3:
		var rise := fmod(_t * 12.0 + i * 7.0, 22.0)
		draw_arc(mach.position + Vector2(20 + sin(_t * 3.0 + i) * 3.0, 20 - rise), 3, PI * 0.2, PI * 1.2, 6, Color(WorldPalette.dim(), 0.55 * (1.0 - rise / 22.0)), 1.2)
	for i in 3:
		var cup := bar.position + Vector2(78 + i * 16, -2)
		draw_rect(Rect2(cup + Vector2(-5, -9), Vector2(10, 9)), [Color("#f6f1e6"), Color("#1f4fc9"), Color("#f6f1e6")][i])
	draw_string(font, bar.position + Vector2(76, -26), "CAFE", HORIZONTAL_ALIGNMENT_LEFT, -1, 13, Color(WorldPalette.gold(), 0.55 + 0.25 * sin(_t * 2.0)))
	_draw_library(font)
	_plant(Vector2(58, 628), 0.7)
	# foosball table, top down
	var fz := Rect2(344, 640, 140, 64)
	draw_colored_polygon(_round_rect(fz.grow(5), 6), Color(0.35, 0.24, 0.16) if not L else Color(0.5, 0.35, 0.22))
	draw_rect(fz, Color(0.2, 0.55, 0.3) if L else Color(0.12, 0.38, 0.2))
	draw_line(Vector2(fz.get_center().x, fz.position.y), Vector2(fz.get_center().x, fz.end.y), Color(1, 1, 1, 0.5), 1.0)
	draw_arc(fz.get_center(), 10, 0, TAU, 16, Color(1, 1, 1, 0.4), 1.0)
	for rod in 4:
		var rx := fz.position.x + 20 + rod * 33
		draw_line(Vector2(rx, fz.position.y - 8), Vector2(rx, fz.end.y + 8), Color(0.8, 0.82, 0.85), 2.0)
		var shift := sin(_t * 3.0 + rod) * 6.0 if _foosball_players > 0 else 0.0
		for man in 2:
			draw_circle(Vector2(rx, fz.position.y + 20 + man * 24 + shift), 4, Color("#1f4fc9") if rod % 2 == 0 else Color("#ff7a59"))
	if _foosball_players > 0:
		var bpos := fz.get_center() + Vector2(sin(_t * 2.3) * 58.0, sin(_t * 3.7) * 24.0)
		draw_circle(bpos, 3, Color(1, 1, 1))
	# sofa (agents sit on it: their feet are at the seat's front edge)
	var sofa := Color(0.30, 0.55, 0.62) if L else Color(0.18, 0.38, 0.45)
	draw_colored_polygon(_round_rect(Rect2(186, 770, 212, 40), 10), sofa.darkened(0.12))
	draw_colored_polygon(_round_rect(Rect2(190, 800, 204, 26), 8), sofa)
	draw_colored_polygon(_round_rect(Rect2(174, 776, 22, 52), 8), sofa.darkened(0.06))
	draw_colored_polygon(_round_rect(Rect2(388, 776, 22, 52), 8), sofa.darkened(0.06))
	for i in 3:
		draw_colored_polygon(_round_rect(Rect2(198 + i * 66, 776, 58, 22), 7), sofa.lightened(0.1))
	# coffee table with mugs and a book
	var table := Rect2(240, 840, 104, 28)
	draw_colored_polygon(_round_rect(table, 9), Color(0.72, 0.52, 0.36) if L else Color(0.42, 0.29, 0.2))
	draw_rect(Rect2(table.position + Vector2(60, 8), Vector2(26, 12)), Color("#1f4fc9"))
	for i in 2:
		var m := table.position + Vector2(18 + i * 24, 14)
		draw_circle(m, 6, Color(0.97, 0.97, 0.95))
		draw_circle(m, 4, Color(0.42, 0.26, 0.16))
		var rise := fmod(_t * 10.0 + i * 9.0, 18.0)
		draw_arc(m + Vector2(sin(_t * 3.0 + i) * 2.0, -8 - rise), 3, PI * 0.2, PI * 1.2, 6, Color(WorldPalette.dim(), 0.5 * (1.0 - rise / 18.0)), 1.2)
	# armchair, beanbag
	var arm := Color(0.85, 0.62, 0.22) if L else Color(0.58, 0.42, 0.16)
	draw_colored_polygon(_round_rect(Rect2(446, 782, 66, 36), 10), arm.darkened(0.12))
	draw_colored_polygon(_round_rect(Rect2(450, 808, 58, 24), 8), arm)
	draw_colored_polygon(_round_rect(Rect2(438, 788, 14, 44), 6), arm.darkened(0.05))
	draw_colored_polygon(_round_rect(Rect2(506, 788, 14, 44), 6), arm.darkened(0.05))
	draw_colored_polygon(_ellipse_pts(Vector2(74, 850), 34, 22), Color(0.56, 0.36, 0.72) if L else Color(0.38, 0.24, 0.5))
	draw_colored_polygon(_ellipse_pts(Vector2(66, 842), 18, 10), Color(0.66, 0.46, 0.82, 0.6) if L else Color(0.48, 0.32, 0.6, 0.6))
	# floor lamp with a warm pool of light
	var lamp := Vector2(546, 742)
	for k in 4:
		draw_circle(lamp + Vector2(-8, 70), 64.0 - k * 14.0, Color(1.0, 0.82, 0.45, (0.035 if L else 0.05) * (k + 1)))
	draw_line(lamp + Vector2(0, 4), lamp + Vector2(0, 98), Color(0.35, 0.37, 0.4), 2.5)
	draw_colored_polygon(_ellipse_pts(lamp + Vector2(0, 98), 10, 3), Color(0.3, 0.32, 0.35))
	draw_colored_polygon(PackedVector2Array([lamp + Vector2(-13, 8), lamp + Vector2(13, 8), lamp + Vector2(8, -10), lamp + Vector2(-8, -10)]), Color(1.0, 0.9, 0.62) if L else Color(0.98, 0.82, 0.48))
	_plant(Vector2(552, 868), 0.85)
	# the name plaque
	var label := "LOUNGE"
	var w := font.get_string_size(label, HORIZONTAL_ALIGNMENT_LEFT, -1, 10).x + 18
	var plaque := Rect2(r.position + Vector2(r.size.x - w - 20, -9), Vector2(w, 18))
	draw_colored_polygon(_round_rect(plaque, 9.0), Color(WorldPalette.gold(), 0.92))
	draw_string(font, plaque.position + Vector2(9, 13), label, HORIZONTAL_ALIGNMENT_LEFT, -1, 10, WorldPalette.floor_color())


## Cream tiles painted in cobalt: the azulejo corner arcs meet across tiles into circles, the
## same motif as the brand mark.
func _azulejo_rug(r: Rect2) -> void:
	var cream := Color("#f6f1e6")
	var blue := Color("#1f4fc9")
	if not WorldPalette.light:
		cream = cream.darkened(0.25)
		blue = blue.lightened(0.05)
	draw_rect(r.grow(5), blue)
	draw_rect(r, cream)
	var s := 26.0
	var cols := int(r.size.x / s)
	var rows := int(r.size.y / s)
	var off := Vector2((r.size.x - cols * s) / 2.0, (r.size.y - rows * s) / 2.0)
	for i in cols + 1:
		for j in rows + 1:
			var p := r.position + off + Vector2(i * s, j * s)
			if i > 0 and j > 0 and i < cols and j < rows:
				draw_arc(p, s * 0.42, 0, TAU, 20, Color(blue, 0.85), 1.4)
			if i < cols and j < rows:
				var c := p + Vector2(s, s) / 2.0
				draw_colored_polygon(PackedVector2Array([c + Vector2(0, -4), c + Vector2(4, 0), c + Vector2(0, 4), c + Vector2(-4, 0)]), blue)
	draw_rect(r, blue, false, 2.0)


func _ellipse_pts(c: Vector2, rx: float, ry: float) -> PackedVector2Array:
	var pts := PackedVector2Array()
	for i in 40:
		var a := float(i) / 40.0 * TAU
		pts.append(c + Vector2(cos(a) * rx, sin(a) * ry))
	return pts
